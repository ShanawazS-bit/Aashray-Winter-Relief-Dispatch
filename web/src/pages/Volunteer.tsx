import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ActiveTaskPanel } from '../components/ActiveTaskPanel';
import { VolunteerLoginModal } from '../components/LoginModal';
import {
  BottomNav,
  BottomSheet,
  BrutalButton,
  BrutalCard,
  BrutalInput,
  BrutalModal,
  BrutalSkeleton,
  BrutalToast,
  DemoBanner,
  MobileShell,
  TopBar,
  type BottomNavItem,
} from '../components/ui';
import {
  acceptVolunteerTicket,
  createBuddyInvite,
  errorText,
  getVolunteerMe,
  joinBuddy,
  leaveBuddy,
  listVolunteerTickets,
  registerVolunteer,
  withdrawVolunteerTicket,
  type TicketPreview as ApiTicketPreview,
  type VolunteerMeResponse,
} from '../lib/api';
import { currentRoles, logout, setDevIdentity } from '../lib/auth';
import { AUTH_MODE } from '../lib/config';
import { DEMO_NEAR, useNearCell } from '../lib/near';
import { usePoll } from '../lib/usePoll';

export type TicketPreview = ApiTicketPreview;

export const supplyLabel = (t: TicketPreview['supplyType']) =>
  t === 'shelter_bed' ? 'Shelter bed' : t === 'blanket_bundle' ? 'Blanket bundle' : t === 'meal_point' ? 'Deliver food to' : '—';

/** Kept exported for Run.tsx backwards compatibility. */
export function TicketCard({ t, children }: { t: TicketPreview; children?: React.ReactNode }) {
  return (
    <BrutalCard style={{ padding: '12px 14px' }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
        {t.food ? (
          <strong>
            Food run: {t.food.portions} {t.food.packaging === 'BULK_VESSELS' ? 'portions in bulk vessels' : 'packed meals'}
          </strong>
        ) : (
          <strong>
            {t.headcount ?? '?'} {t.headcount === 1 ? 'person' : 'people'}
          </strong>
        )}
        {t.food?.vehicleRequired && <span className="nb-chip">CAR/VAN REQUIRED</span>}
        {t.urgency && <span className="nb-pill nb-pill--terracotta">URGENCY: {t.urgency === 3 ? 'HIGH' : t.urgency === 2 ? 'MED' : 'LOW'}</span>}
        {t.night && <span className="nb-chip">NIGHT • 2 VOLUNTEERS</span>}
      </div>
      <p className="nb-muted" style={{ margin: '0 0 6px' }}>
        Area <code>{t.area}</code>
        {t.distanceKm !== undefined && <> • {t.distanceKm} km</>} • {t.ageMinutes}m ago • {t.confidence}
      </p>
      {t.destinationName && (
        <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 700 }}>
          {supplyLabel(t.supplyType)}: {t.destinationName}
        </p>
      )}
      {children}
    </BrutalCard>
  );
}

/** Coarse ~5 km radius visual with zero exact GPS coordinates. */
function CoarseAreaThumb() {
  return (
    <div style={{ width: 108, flexShrink: 0, textAlign: 'center' }}>
      <div
        style={{
          border: '2px solid #0D0D0D',
          borderRadius: 8,
          overflow: 'hidden',
          background: '#E8DFCC',
        }}
      >
        <svg viewBox="0 0 108 66" width="108" height="66" style={{ display: 'block' }} aria-hidden="true">
          <path d="M0 18 L108 12 M0 48 L108 54 M25 0 L34 66 M78 0 L70 66" stroke="#CFC4AE" strokeWidth="4" />
          <path d="M0 32 L108 30 M54 0 L52 66" stroke="#EDDBBB" strokeWidth="5" />
          <circle cx="54" cy="33" r="22" fill="rgba(194, 72, 51, 0.22)" stroke="#0D0D0D" strokeWidth="1.75" strokeDasharray="4 3" />
        </svg>
      </div>
      <div style={{ fontSize: 8.5, fontWeight: 800, lineHeight: 1.15, marginTop: 4, color: '#524C44' }}>
        COARSE AREA ONLY • NO PHOTO BEFORE ACCEPT
      </div>
    </div>
  );
}

export default function Volunteer() {
  const [params, setParams] = useSearchParams();
  const initialTab = params.get('tab') === 'active' ? 'active' : 'alerts';

  const [tab, setTab] = useState<'alerts' | 'active'>(initialTab);
  const [onDuty, setOnDuty] = useState(true);
  const [hasVolRole, setHasVolRole] = useState<boolean | null>(null);
  const [me, setMe] = useState<VolunteerMeResponse | null>(null);
  const [loadingMe, setLoadingMe] = useState(true);

  const [buddyOpen, setBuddyOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'error' | 'success' } | null>(null);

  async function refreshMe() {
    setLoadingMe(true);
    try {
      const roles = await currentRoles();
      const isVol = roles.includes('volunteer');
      setHasVolRole(isVol);
      if (!isVol) {
        setMe(null);
        return;
      }
      setMe(await getVolunteerMe());
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setLoadingMe(false);
    }
  }

  useEffect(() => {
    void refreshMe();
  }, []);

  const registered = me?.registered === true;
  const approved = registered && me?.approved === true;

  const loc = useNearCell();
  const near = loc.near;

  const mePoll = usePoll(
    () => (hasVolRole ? getVolunteerMe() : Promise.resolve<VolunteerMeResponse | null>(null)),
    8_000,
    [hasVolRole],
  );
  const liveMe = mePoll.data ?? me;

  const alertsPoll = usePoll(
    () => (approved && onDuty && near ? listVolunteerTickets(near) : Promise.resolve<TicketPreview[]>([])),
    8_000,
    [approved, onDuty, near],
  );

  // If volunteer is first acceptor on a night run, ticket is still open (pending_second_accept), not active yet.
  const waitingTicket = alertsPoll.data?.find((t) => t.iAmFirstAcceptor);
  const activeTicketId =
    liveMe?.activeTicketId && liveMe.activeTicketId !== waitingTicket?.ticketId ? liveMe.activeTicketId : null;

  async function handleRegister() {
    setBusyId('register');
    try {
      await registerVolunteer();
      await refreshMe();
      setToast({ msg: 'Registered as volunteer! Waiting for coordinator approval.', tone: 'success' });
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setBusyId(null);
    }
  }

  async function handleAccept(ticketId: string) {
    setBusyId(ticketId);
    setToast(null);
    try {
      const res = await acceptVolunteerTicket(ticketId);
      await Promise.all([alertsPoll.refresh(), mePoll.refresh()]);
      if (res.status === 'assigned') {
        setTab('active');
        setParams({ tab: 'active' });
        setToast({ msg: 'Task accepted! Exact location & blurred photo unlocked.', tone: 'success' });
      } else {
        setToast({ msg: 'Accepted first slot! Waiting for a second verified volunteer.', tone: 'success' });
      }
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setBusyId(null);
    }
  }

  async function handleWithdrawFirstAccept(ticketId: string) {
    setBusyId(ticketId);
    try {
      await withdrawVolunteerTicket(ticketId);
      await Promise.all([alertsPoll.refresh(), mePoll.refresh()]);
      setToast({ msg: 'Withdrew your night-run hold.', tone: 'success' });
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setBusyId(null);
    }
  }

  const staffNavItems: BottomNavItem[] = [
    {
      id: 'alerts',
      label: 'Alerts',
      icon: 'alerts',
      onClick: () => {
        setTab('alerts');
        setParams({});
      },
    },
    {
      id: 'active',
      label: 'Active',
      icon: 'active',
      onClick: () => {
        setTab('active');
        setParams({ tab: 'active' });
      },
    },
    { id: 'map', label: 'Map', to: '/coordinator', icon: 'map' },
    { id: 'shelters', label: 'Shelters', to: '/caretaker', icon: 'shelters' },
    { id: 'trusted', label: 'Trusted', to: '/coordinator?tab=volunteers', icon: 'trusted' },
  ];

  const statusPillLabel = liveMe?.kind === 'partner_vehicle' ? '★ PARTNER' : liveMe?.verified ? '★ VERIFIED' : '★ DAY ONLY';

  return (
    <MobileShell hasBottomNav>
      <TopBar
        mode={hasVolRole ? 'staff' : 'citizen'}
        onDuty={onDuty}
        onToggleDuty={approved ? () => setOnDuty((d) => !d) : undefined}
        buddyActive={!!liveMe?.buddy}
        onBuddyClick={approved ? () => setBuddyOpen(true) : undefined}
        roleLabel={statusPillLabel}
        onMenuClick={() => setMenuOpen(true)}
        onLoginClick={() => setLoginOpen(true)}
      />
      <DemoBanner
        showRoleSwitcher
        onRoleChange={() => {
          void refreshMe();
        }}
      />
      <BrutalToast message={toast?.msg ?? null} tone={toast?.tone ?? 'neutral'} onDismiss={() => setToast(null)} />

      <main style={{ padding: '12px 14px 20px', display: 'flex', flexDirection: 'column', gap: 12, flex: 1 }}>
        {/* Status strip for verified/points */}
        {approved && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span className="nb-pill" style={{ fontSize: 11 }}>
              {statusPillLabel}
            </span>
            {activeTicketId && tab === 'alerts' && (
              <button
                type="button"
                className="nb-pill nb-pill--emerald"
                onClick={() => {
                  setTab('active');
                  setParams({ tab: 'active' });
                }}
              >
                Open Active Task →
              </button>
            )}
          </div>
        )}

        {loadingMe && (
          <>
            <BrutalSkeleton height={110} />
            <BrutalSkeleton height={150} />
          </>
        )}

        {/* Not signed in as volunteer */}
        {!loadingMe && !hasVolRole && (
          <BrutalCard>
            <h2 style={{ marginTop: 0 }}>Volunteer Dispatch Sign In</h2>
            <p className="nb-muted" style={{ marginTop: 0 }}>
              Sign in as an approved volunteer to receive nearby alerts and coordinate winter relief runs.
            </p>
            {AUTH_MODE === 'dev' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <BrutalButton
                  variant="primary"
                  fullWidth
                  onClick={() => {
                    setDevIdentity({ user: 'vol-fake-asha', role: 'volunteer' });
                    void refreshMe();
                  }}
                >
                  Continue as [FAKE] Asha (Verified Volunteer)
                </BrutalButton>
                <BrutalButton variant="secondary" fullWidth onClick={() => setLoginOpen(true)}>
                  Choose another dev identity
                </BrutalButton>
              </div>
            ) : (
              <BrutalButton variant="primary" fullWidth onClick={() => setLoginOpen(true)}>
                Sign in / Sign up as Volunteer
              </BrutalButton>
            )}
          </BrutalCard>
        )}

        {/* Registered === false */}
        {!loadingMe && hasVolRole && liveMe && !liveMe.registered && (
          <BrutalCard>
            <h2 style={{ marginTop: 0 }}>Complete Volunteer Registration</h2>
            <p className="nb-muted" style={{ marginTop: 0 }}>
              Register your volunteer profile so a coordinator can review and approve you for dispatch alerts.
            </p>
            <BrutalButton variant="primary" fullWidth disabled={busyId === 'register'} onClick={() => void handleRegister()}>
              {busyId === 'register' ? 'Registering…' : 'Register as Volunteer'}
            </BrutalButton>
          </BrutalCard>
        )}

        {/* Approved === false */}
        {!loadingMe && hasVolRole && liveMe?.registered && !liveMe.approved && (
          <BrutalCard style={{ background: '#F6E6C2' }}>
            <span className="nb-chip" style={{ marginBottom: 8 }}>
              PENDING APPROVAL
            </span>
            <h2 style={{ margin: '4px 0' }}>Waiting for Coordinator Approval</h2>
            <p style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>
              Your volunteer registration is recorded. A coordinator must approve your account before you can view open alerts.
            </p>
          </BrutalCard>
        )}

        {/* APPROVED: ALERTS TAB */}
        {!loadingMe && approved && tab === 'alerts' && (
          <>
            {/* Black Banner Pill over horizontal rule */}
            <div style={{ position: 'relative', textAlign: 'center', margin: '2px 0' }}>
              <div aria-hidden="true" style={{ position: 'absolute', top: '50%', left: 0, right: 0, height: 2, background: '#0D0D0D', zIndex: 0 }} />
              <span
                style={{
                  position: 'relative',
                  zIndex: 1,
                  display: 'inline-block',
                  background: '#0D0D0D',
                  color: '#FFFFFF',
                  borderRadius: 6,
                  padding: '3px 12px',
                  fontSize: 11,
                  fontWeight: 800,
                  letterSpacing: '0.04em',
                }}
              >
                {onDuty ? `NEARBY ALERTS • ${alertsPoll.data?.length ?? 0} AVAILABLE` : 'OFF-DUTY • ALERTS PAUSED'}
              </span>
            </div>

            {!onDuty && (
              <BrutalCard style={{ textAlign: 'center' }}>
                <p className="nb-muted" style={{ marginTop: 0 }}>
                  You are currently off-duty. Switch On-Duty to receive nearby alerts.
                </p>
                <BrutalButton variant="success" fullWidth onClick={() => setOnDuty(true)}>
                  Go On-Duty
                </BrutalButton>
              </BrutalCard>
            )}

            {onDuty && loc.error && (
              <BrutalCard style={{ background: '#F6E6C2' }}>
                <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 700 }}>{loc.error}</p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <BrutalButton variant="secondary" onClick={loc.locate} style={{ fontSize: 13 }}>
                    Retry Location
                  </BrutalButton>
                  {AUTH_MODE === 'dev' && (
                    <BrutalButton variant="pine" onClick={() => loc.setNear(DEMO_NEAR)} style={{ fontSize: 13 }}>
                      Use Demo Area (Ranchi)
                    </BrutalButton>
                  )}
                </div>
              </BrutalCard>
            )}

            {onDuty && !near && !loc.error && <BrutalSkeleton height={130} />}

            {onDuty && alertsPoll.error && (
              <BrutalCard style={{ background: '#FDE8E4', borderColor: 'var(--bg-terracotta)' }}>
                <p className="error" style={{ margin: 0, fontSize: 13 }}>{alertsPoll.error}</p>
              </BrutalCard>
            )}

            {onDuty && near && alertsPoll.data?.length === 0 && !alertsPoll.error && (
              <BrutalCard variant="dashed" style={{ textAlign: 'center', padding: '22px 14px' }}>
                <p className="nb-muted" style={{ margin: 0 }}>
                  No open alerts within 20 km right now. Polling automatically every 8 seconds.
                </p>
              </BrutalCard>
            )}

            {onDuty &&
              alertsPoll.data?.map((t) => {
                const isFood = t.food !== null;
                const isSupply = !isFood && (t.supplyType === 'shelter_bed' || t.supplyType === 'blanket_bundle');
                const urgencyLabel = t.urgency === 3 ? 'HIGH' : t.urgency === 2 ? 'MED' : 'LOW';
                const ctaLabel = isFood ? 'CLAIM FOOD RUN' : isSupply ? 'ACCEPT PICKUP' : 'ACCEPT TASK';

                return (
                  <BrutalCard key={t.ticketId} style={{ padding: '13px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 16, fontWeight: 800, lineHeight: 1.2 }}>
                          {isFood ? 'Food Rescue' : `Area ${t.area}`} • {t.distanceKm ?? '?'} km
                        </div>

                        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', margin: '7px 0' }}>
                          {t.urgency && (
                            <span className="nb-pill nb-pill--terracotta" style={{ minHeight: 24, padding: '2px 8px', fontSize: 10 }}>
                              URGENCY: {urgencyLabel}
                            </span>
                          )}
                          {isSupply && (
                            <span className="nb-pill nb-pill--sand" style={{ minHeight: 24, padding: '2px 8px', fontSize: 10 }}>
                              SUPPLY PICKUP
                            </span>
                          )}
                          {isFood && (
                            <span className="nb-pill nb-pill--terracotta" style={{ minHeight: 24, padding: '2px 8px', fontSize: 10 }}>
                              FOOD RESCUE
                            </span>
                          )}
                          {t.food?.vehicleRequired && (
                            <span className="nb-chip" style={{ fontSize: 10 }}>
                              CAR/VAN REQUIRED
                            </span>
                          )}
                          {t.night && (
                            <span className="nb-chip" style={{ background: '#1E293B', color: '#FFFFFF', fontSize: 10 }}>
                              NIGHT • 2 VOLS
                            </span>
                          )}
                          {t.waitingForSecond && (
                            <span className="nb-pill nb-pill--sand" style={{ minHeight: 24, padding: '2px 8px', fontSize: 10 }}>
                              NEEDS 2ND VOLUNTEER
                            </span>
                          )}
                        </div>

                        {t.food ? (
                          <p className="nb-muted" style={{ margin: 0, fontSize: 12.5, fontWeight: 600 }}>
                            {t.food.portions} {t.food.packaging === 'BULK_VESSELS' ? 'bulk portions' : 'packed meals'} • {t.food.minutesLeft}m left
                            {t.destinationName ? ` • ${t.destinationName}` : ''}
                          </p>
                        ) : (
                          <p className="nb-muted" style={{ margin: 0, fontSize: 12.5, fontWeight: 600 }}>
                            {t.headcount ?? 1} {t.headcount === 1 ? 'Person' : 'People'} • Reported {t.ageMinutes}m ago
                            {t.destinationName ? ` • ${t.destinationName}` : ''}
                          </p>
                        )}
                      </div>

                      <CoarseAreaThumb />
                    </div>

                    {t.iAmFirstAcceptor ? (
                      <div
                        style={{
                          marginTop: 10,
                          padding: '10px',
                          borderRadius: 8,
                          border: '2px solid #0D0D0D',
                          background: '#F6E6C2',
                        }}
                      >
                        <div style={{ fontSize: 12.5, fontWeight: 800, marginBottom: 8 }}>
                          ⏳ Accepted first slot — waiting for a second verified volunteer.
                        </div>
                        <BrutalButton
                          variant="secondary"
                          fullWidth
                          disabled={busyId === t.ticketId}
                          onClick={() => void handleWithdrawFirstAccept(t.ticketId)}
                          style={{ minHeight: 38, fontSize: 13 }}
                        >
                          {busyId === t.ticketId ? 'Withdrawing…' : 'WITHDRAW ACCEPT'}
                        </BrutalButton>
                      </div>
                    ) : (
                      <BrutalButton
                        variant={isSupply ? 'secondary' : 'primary'}
                        fullWidth
                        disabled={busyId === t.ticketId}
                        onClick={() => void handleAccept(t.ticketId)}
                        style={{ marginTop: 10, fontSize: 13.5, minHeight: 42 }}
                      >
                        {busyId === t.ticketId ? 'Accepting…' : t.waitingForSecond ? 'ACCEPT 2ND NIGHT SLOT' : ctaLabel}
                      </BrutalButton>
                    )}
                  </BrutalCard>
                );
              })}
          </>
        )}

        {/* APPROVED: ACTIVE TAB */}
        {!loadingMe && approved && tab === 'active' && (
          activeTicketId ? (
            <ActiveTaskPanel
              ticketId={activeTicketId}
              onFinished={(message) => {
                setToast({ msg: message, tone: 'success' });
                setTab('alerts');
                setParams({});
                void Promise.all([alertsPoll.refresh(), mePoll.refresh()]);
              }}
            />
          ) : (
            <BrutalCard style={{ textAlign: 'center', padding: '24px 16px' }}>
              <h2 style={{ marginTop: 0 }}>No Active Task</h2>
              <p className="nb-muted" style={{ marginTop: 0 }}>
                Accept an incoming alert from the Alerts tab to unlock the exact location and blurred photo.
              </p>
              <BrutalButton
                variant="primary"
                onClick={() => {
                  setTab('alerts');
                  setParams({});
                }}
              >
                Go to Alerts
              </BrutalButton>
            </BrutalCard>
          )
        )}
      </main>

      <BottomNav mode="staff" activeId={tab} items={staffNavItems} />

      {/* Buddy Team Modal */}
      {liveMe && (
        <BuddyModal
          open={buddyOpen}
          onClose={() => setBuddyOpen(false)}
          me={liveMe}
          onRefresh={async () => {
            await mePoll.refresh();
          }}
          onToast={(msg, tone) => setToast({ msg, tone })}
        />
      )}

      {/* Staff Menu Sheet */}
      <BottomSheet open={menuOpen} onClose={() => setMenuOpen(false)} title="Volunteer Menu">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Link to="/" className="nb-btn nb-btn--secondary nb-btn--full" onClick={() => setMenuOpen(false)}>
            Citizen Home
          </Link>
          <Link to="/coordinator" className="nb-btn nb-btn--secondary nb-btn--full" onClick={() => setMenuOpen(false)}>
            Coordinator Console
          </Link>
          <Link to="/caretaker" className="nb-btn nb-btn--secondary nb-btn--full" onClick={() => setMenuOpen(false)}>
            Caretaker Handoffs
          </Link>
          <Link to="/donor" className="nb-btn nb-btn--secondary nb-btn--full" onClick={() => setMenuOpen(false)}>
            Food Donor Portal
          </Link>
          <BrutalButton
            variant="danger"
            fullWidth
            onClick={async () => {
              await logout();
              setMenuOpen(false);
              void refreshMe();
            }}
          >
            Sign Out
          </BrutalButton>
        </div>
      </BottomSheet>

      <VolunteerLoginModal
        open={loginOpen}
        onClose={() => {
          setLoginOpen(false);
          void refreshMe();
        }}
        preferredRole="volunteer"
      />
    </MobileShell>
  );
}

function BuddyModal({
  open,
  onClose,
  me,
  onRefresh,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  me: VolunteerMeResponse;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone: 'error' | 'success') => void;
}) {
  const [invite, setInvite] = useState<{ code: string; expiresInMinutes: number } | null>(null);
  const [entry, setEntry] = useState('');
  const [busy, setBusy] = useState(false);

  async function generateInvite() {
    setBusy(true);
    try {
      const res = await createBuddyInvite();
      setInvite(res);
    } catch (err) {
      onToast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleJoin(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await joinBuddy(entry.trim());
      setEntry('');
      setInvite(null);
      await onRefresh();
      onToast('Paired with buddy team!', 'success');
      onClose();
    } catch (err) {
      onToast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleLeave() {
    setBusy(true);
    try {
      await leaveBuddy();
      await onRefresh();
      onToast('Buddy pairing ended.', 'success');
    } catch (err) {
      onToast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <BrutalModal open={open} onClose={onClose} badge="BUDDY TEAM" title="Buddy Pairing">
      {me.buddy ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <BrutalCard variant="parchment" style={{ padding: '12px' }}>
            <div style={{ fontSize: 15, fontWeight: 800 }}>Paired with {me.buddy.displayName}</div>
            <div style={{ marginTop: 6 }}>
              <span className={`nb-pill ${me.buddy.verified ? 'nb-pill--emerald' : 'nb-pill--sand'}`}>
                {me.buddy.verified ? 'VERIFIED ✓ (Night-ready if you are too)' : 'NOT VERIFIED (Daytime runs only)'}
              </span>
            </div>
            <p className="nb-muted" style={{ margin: '8px 0 0' }}>
              When either partner accepts an open run, both are claimed atomically.
            </p>
          </BrutalCard>
          <BrutalButton variant="danger" fullWidth disabled={busy || !!me.activeTicketId} onClick={() => void handleLeave()}>
            {me.activeTicketId ? 'Finish active run before unpairing' : busy ? 'Unpairing…' : 'Leave Buddy Team'}
          </BrutalButton>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p className="nb-muted" style={{ margin: 0 }}>
            Pair up at shift start so one accept assigns both of you. At night, both buddies must be verified.
          </p>

          {invite ? (
            <div
              style={{
                border: '2px solid #0D0D0D',
                borderRadius: 10,
                background: '#F6E6C2',
                padding: '12px',
                textAlign: 'center',
              }}
            >
              <div className="nb-eyebrow" style={{ color: '#0D0D0D' }}>
                SHARE THIS 6-DIGIT CODE
              </div>
              <div style={{ fontSize: 32, fontWeight: 800, letterSpacing: '0.25em', margin: '4px 0' }}>{invite.code}</div>
              <div className="nb-muted" style={{ fontSize: 12 }}>
                Expires in {invite.expiresInMinutes} minutes • Single use
              </div>
            </div>
          ) : (
            <BrutalButton variant="pine" fullWidth disabled={busy} onClick={() => void generateInvite()}>
              {busy ? 'Generating…' : 'Generate 6-Digit Invite Code'}
            </BrutalButton>
          )}

          <form onSubmit={handleJoin} style={{ borderTop: '2px dashed var(--border-dashed)', paddingTop: 10 }}>
            <BrutalInput
              label="Or enter buddy's 6-digit code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              value={entry}
              onChange={(e) => setEntry(e.target.value.replace(/\D/g, ''))}
              placeholder="123456"
              style={{ textAlign: 'center', fontSize: 20, fontWeight: 800, letterSpacing: '0.2em' }}
            />
            <BrutalButton type="submit" variant="primary" fullWidth disabled={busy || entry.length !== 6}>
              Join Buddy Team
            </BrutalButton>
          </form>
        </div>
      )}
    </BrutalModal>
  );
}
