import { useEffect, useState } from 'react';
import { VolunteerLoginModal } from '../components/LoginModal';
import { StockEditor } from '../components/StockEditor';
import {
  BottomNav,
  BrutalButton,
  BrutalCard,
  BrutalSkeleton,
  BrutalToast,
  DemoBanner,
  MobileShell,
  SectionHeaderBox,
  TopBar,
} from '../components/ui';
import {
  errorText,
  getCaretakerStock,
  issueCaretakerCode,
  listCaretakerIncoming,
  setCaretakerStock,
  type StockItem,
  type CaretakerCodeResponse,
  type CaretakerIncomingItem,
} from '../lib/api';
import { currentRoles, setDevIdentity } from '../lib/auth';
import { AUTH_MODE } from '../lib/config';
import { usePoll } from '../lib/usePoll';

/** Shelter caretaker: sees incoming runs for their shelter only (no locations) and issues 6-digit handoff codes. */
export default function Caretaker() {
  const [hasRole, setHasRole] = useState<boolean | null>(null);
  const [codes, setCodes] = useState<Record<string, CaretakerCodeResponse>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'error' | 'success' } | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);

  async function refreshRole() {
    const roles = await currentRoles();
    setHasRole(roles.includes('caretaker'));
  }

  useEffect(() => {
    void refreshRole();
  }, []);

  const list = usePoll(
    () => (hasRole ? listCaretakerIncoming() : Promise.resolve<CaretakerIncomingItem[]>([])),
    8_000,
    [hasRole],
  );

  const stock = usePoll(() => (hasRole ? getCaretakerStock() : Promise.resolve<StockItem[]>([])), 30_000, [hasRole]);

  async function issue(ticketId: string) {
    setBusyId(ticketId);
    setToast(null);
    try {
      const c = await issueCaretakerCode(ticketId);
      setCodes((prev) => ({ ...prev, [ticketId]: c }));
      await list.refresh();
      setToast({ msg: 'One-time handoff code generated.', tone: 'success' });
    } catch (e) {
      setToast({ msg: errorText(e), tone: 'error' });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <MobileShell hasBottomNav>
      <TopBar mode={hasRole ? 'staff' : 'citizen'} roleLabel="CARETAKER" onLoginClick={() => setLoginOpen(true)} />
      <DemoBanner
        showRoleSwitcher
        onRoleChange={() => {
          void refreshRole();
        }}
      />
      <BrutalToast message={toast?.msg ?? null} tone={toast?.tone ?? 'neutral'} onDismiss={() => setToast(null)} />

      <main style={{ padding: '12px 16px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <SectionHeaderBox>Incoming Handoffs</SectionHeaderBox>

        <BrutalCard variant="parchment" style={{ padding: '10px 12px' }}>
          <p className="nb-muted" style={{ margin: 0, fontWeight: 600 }}>
            When the volunteer team arrives and the person or food is checked in, generate a single-use code and read it to the volunteer.
          </p>
        </BrutalCard>

        {hasRole === null && <BrutalSkeleton height={120} />}

        {hasRole === false && (
          <BrutalCard>
            <h2 style={{ marginTop: 0 }}>Caretaker Sign In</h2>
            <p className="nb-muted" style={{ marginTop: 0 }}>
              Caretaker accounts are scoped to their assigned shelter or meal point.
            </p>
            {AUTH_MODE === 'dev' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <BrutalButton
                  variant="pine"
                  fullWidth
                  onClick={() => {
                    setDevIdentity({ user: 'care-fake-1', role: 'caretaker', shelter: 'shelter-fake-01' });
                    void refreshRole();
                  }}
                >
                  Continue as Caretaker (Morabadi Shelter)
                </BrutalButton>
                <BrutalButton variant="secondary" fullWidth onClick={() => setLoginOpen(true)}>
                  Choose another dev identity
                </BrutalButton>
              </div>
            ) : (
              <BrutalButton variant="pine" fullWidth onClick={() => setLoginOpen(true)}>
                Sign In as Caretaker
              </BrutalButton>
            )}
          </BrutalCard>
        )}

        {hasRole && list.error && (
          <BrutalCard style={{ background: '#FDE8E4', borderColor: 'var(--bg-terracotta)' }}>
            <p className="error" style={{ margin: 0 }}>{list.error}</p>
          </BrutalCard>
        )}

        {hasRole && list.data === undefined && !list.error && <BrutalSkeleton height={120} />}

        {hasRole && list.data?.length === 0 && (
          <BrutalCard variant="dashed" style={{ textAlign: 'center', padding: '22px 14px' }}>
            <p className="nb-muted" style={{ margin: 0 }}>
              No incoming volunteer runs right now.
            </p>
          </BrutalCard>
        )}

        {hasRole && (stock.data?.length ?? 0) > 0 && (
          <>
            <SectionHeaderBox>Tonight's Stock</SectionHeaderBox>
            <BrutalCard style={{ padding: '14px' }}>
              <p className="nb-muted" style={{ margin: '0 0 10px', fontSize: 12.5, fontWeight: 600 }}>
                Count what is free right now. Runs already on their way keep their place.
              </p>
              <StockEditor
                items={stock.data!}
                save={async (id, n, open) => {
                  await setCaretakerStock(id, n, open);
                  await stock.refresh();
                }}
                onDone={(msg, tone) => setToast({ msg, tone })}
              />
            </BrutalCard>
          </>
        )}
        {hasRole && stock.error && <p className="error" style={{ margin: 0 }}>{stock.error}</p>}

        {hasRole &&
          list.data?.map((t) => (
            <BrutalCard key={t.ticketId} style={{ padding: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <strong style={{ fontSize: 16 }}>Ref #{t.ref}</strong>
                <span className="nb-pill nb-pill--sand">{t.status.replace('_', ' ').toUpperCase()}</span>
              </div>

              {t.food ? (
                <p style={{ margin: '0 0 12px', fontSize: 13.5, fontWeight: 600 }}>
                  Food incoming: <strong>{t.food.portions}</strong>{' '}
                  {t.food.packaging === 'BULK_VESSELS'
                    ? 'portions in bulk vessels (have serving utensils ready)'
                    : 'packed meals'}
                  . Inspect food before issuing code.
                </p>
              ) : (
                <p style={{ margin: '0 0 12px', fontSize: 14, fontWeight: 700 }}>
                  {t.people} {t.people === 1 ? 'bed' : 'beds'} reserved
                </p>
              )}

              {codes[t.ticketId] ? (
                <div
                  aria-live="polite"
                  style={{
                    border: '2px solid #0D0D0D',
                    borderRadius: 10,
                    background: '#F6E6C2',
                    padding: '12px',
                    textAlign: 'center',
                  }}
                >
                  <div className="nb-eyebrow" style={{ color: '#0D0D0D' }}>
                    READ THIS CODE TO VOLUNTEER
                  </div>
                  <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: '0.28em', margin: '4px 0' }}>
                    {codes[t.ticketId]!.code}
                  </div>
                  <div className="nb-muted" style={{ fontSize: 12 }}>
                    Valid until {new Date(codes[t.ticketId]!.expiresAt).toLocaleTimeString()}
                  </div>
                </div>
              ) : (
                <BrutalButton
                  variant="pine"
                  fullWidth
                  disabled={busyId === t.ticketId}
                  onClick={() => void issue(t.ticketId)}
                >
                  {busyId === t.ticketId
                    ? 'Generating…'
                    : t.codeIssued
                      ? 'GENERATE NEW 6-DIGIT HANDOFF CODE'
                      : 'GENERATE 6-DIGIT HANDOFF CODE'}
                </BrutalButton>
              )}
            </BrutalCard>
          ))}
      </main>

      <BottomNav mode="staff" activeId="shelters" />
      <VolunteerLoginModal
        open={loginOpen}
        onClose={() => {
          setLoginOpen(false);
          void refreshRole();
        }}
        preferredRole="caretaker"
      />
    </MobileShell>
  );
}
