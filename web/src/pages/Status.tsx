import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CitizenMenuSheet, VolunteerLoginModal } from '../components/LoginModal';
import {
  BottomNav,
  BrutalButton,
  BrutalCard,
  BrutalSkeleton,
  BrutalToast,
  CheckIcon,
  DemoBanner,
  HeartIcon,
  MobileShell,
  SectionHeaderBox,
  TopBar,
} from '../components/ui';
import { cancelReport, errorText, getReportStatus, type ReportStatusView } from '../lib/api';
import { findDemoDonation } from '../lib/donations';
import { useI18n } from '../lib/i18n';
import { findMyReport, flushQueue, isPending, markCancelled } from '../lib/reports';
import { usePoll } from '../lib/usePoll';

const STEPS: ReportStatusView['state'][] = ['Received', 'Assigned', 'Resolved'];

export default function Status() {
  const { reportId = '' } = useParams();
  const { t } = useI18n();

  const isDemo = reportId.startsWith('demo-');
  const demoDonation = isDemo ? findDemoDonation(reportId) : undefined;
  const mine = !isDemo ? findMyReport(reportId) : undefined;

  const [pendingOffline, setPendingOffline] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const poll = usePoll<ReportStatusView | null>(
    async () => {
      if (isDemo || !mine) return null;
      const p = await isPending(reportId);
      setPendingOffline(p);
      if (p) {
        void flushQueue();
        return null;
      }
      return getReportStatus(reportId, mine.statusToken);
    },
    10_000,
    [reportId, isDemo, mine?.statusToken],
  );

  const currentState: ReportStatusView['state'] | null = isDemo
    ? null // a demo donation never moves: nothing was sent
    : (poll.data?.state ?? (pendingOffline ? 'Received' : null));

  const activeStepIdx = currentState ? STEPS.indexOf(currentState) : -1;

  const summaryMessage = isDemo
    ? `[DEMO] ${demoDonation?.item === 'meal' ? 'Meal sponsorship' : 'Blanket donation'} preview: nothing was sent.`
    : (poll.data?.message ?? 'Report logged. If others nearby have already reported, your update boosts priority.');

  async function doCancel() {
    if (!mine) return;
    setCancelling(true);
    try {
      await cancelReport(reportId, mine.statusToken);
      markCancelled(reportId);
      setToast(t('Report cancelled. Thank you for letting us know.'));
      await poll.refresh();
    } catch (e) {
      setToast(t(errorText(e)));
    } finally {
      setCancelling(false);
      setConfirmCancel(false);
    }
  }

  async function shareImpact() {
    const shareText = `Aashray Winter Relief: ${summaryMessage}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Aashray Winter Relief', text: shareText });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(shareText);
        setToast('Impact summary copied to clipboard!');
      } else {
        setToast(shareText);
      }
    } catch {
      /* user cancelled share dialog */
    }
  }

  return (
    <MobileShell hasBottomNav>
      <TopBar mode="citizen" onLoginClick={() => setLoginOpen(true)} onMenuClick={() => setMenuOpen(true)} />
      <DemoBanner showRoleSwitcher={false} />
      <BrutalToast message={toast} tone="success" onDismiss={() => setToast(null)} />

      <main style={{ padding: '12px 16px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <SectionHeaderBox>{t('Status & Proof')}</SectionHeaderBox>

        {!isDemo && !mine && (
          <BrutalCard style={{ textAlign: 'center' }}>
            <p className="error" style={{ marginTop: 0 }}>
              {t('We could not find this report on this device.')}
            </p>
            <Link to="/track" className="nb-btn nb-btn--secondary">
              {t('Back')}
            </Link>
          </BrutalCard>
        )}

        {(isDemo || mine) && (
          <>
            {pendingOffline && (
              <BrutalCard style={{ background: '#F6E6C2', padding: '10px 12px' }}>
                <p style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>
                  {t('Saved on your phone. It will send automatically when you are back online.')}
                </p>
              </BrutalCard>
            )}

            {poll.error && !pendingOffline && (
              <BrutalCard style={{ background: '#FDE8E4', borderColor: 'var(--bg-terracotta)', padding: '10px 12px' }}>
                <p className="error" style={{ margin: 0, fontSize: 13 }}>
                  {poll.error}
                </p>
              </BrutalCard>
            )}

            {/* 3-Node Emerald Horizontal Progress Stepper */}
            <BrutalCard style={{ padding: '14px 12px' }}>
              <div
                role="list"
                aria-label="Report progress"
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr 1fr',
                  alignItems: 'center',
                  position: 'relative',
                  padding: '2px 0',
                }}
              >
                {/* Connecting track */}
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 16,
                    left: '16.6%',
                    right: '16.6%',
                    height: 6,
                    background: '#D5CCB9',
                    border: '1.5px solid #0D0D0D',
                    zIndex: 0,
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: activeStepIdx <= 0 ? '0%' : activeStepIdx === 1 ? '50%' : '100%',
                      background: 'var(--accent-emerald)',
                      transition: 'width 200ms ease',
                    }}
                  />
                </div>

                {STEPS.map((s, i) => {
                  const done = i <= activeStepIdx;
                  return (
                    <div
                      key={s}
                      role="listitem"
                      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, zIndex: 1 }}
                    >
                      <div
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: '9999px',
                          border: '2px solid #0D0D0D',
                          background: done ? 'var(--accent-emerald)' : 'var(--surface-cream)',
                          color: '#FFFFFF',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {done && <CheckIcon size={15} />}
                      </div>
                      <span style={{ fontSize: 12, fontWeight: 800, color: '#0D0D0D' }}>{t(s)}</span>
                    </div>
                  );
                })}
              </div>
            </BrutalCard>

            {!isDemo && !poll.data && !pendingOffline && !poll.error && <BrutalSkeleton height={84} />}

            {/* PROOF OF DELIVERY Card */}
            <BrutalCard style={{ padding: '14px' }}>
              <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 8 }}>
                {t('PROOF OF DELIVERY')}
              </div>

              <div
                style={{
                  position: 'relative',
                  height: 112,
                  borderRadius: 10,
                  border: '2px solid #0D0D0D',
                  overflow: 'hidden',
                  background:
                    currentState === 'Resolved'
                      ? 'linear-gradient(135deg, #8B5E3C 0%, #C89B54 45%, #524C44 100%)'
                      : 'linear-gradient(135deg, #D5CCB9 0%, #B8B0A0 100%)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 12,
                }}
              >
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    backdropFilter: 'blur(8px)',
                    background: 'rgba(247, 243, 233, 0.25)',
                  }}
                />
                <span
                  className="nb-pill"
                  style={{
                    position: 'relative',
                    zIndex: 1,
                    background: 'rgba(247, 243, 233, 0.94)',
                    fontSize: 12,
                    fontWeight: 800,
                    padding: '5px 12px',
                  }}
                >
                  {isDemo
                    ? t('[DEMO] Nothing was sent')
                    : currentState === 'Resolved'
                      ? `✓ ${t('Closed • Photo deleted for privacy')}`
                      : t('Protected by Privacy Blur')}
                </span>
              </div>

              <p className="nb-muted" style={{ margin: '8px 0 0', fontWeight: 600 }}>
                {isDemo
                  ? t('Donations are not collected yet. This page only shows how it will look.')
                  : t('You will not see who is helping or where. That keeps everyone safe.')}
              </p>
            </BrutalCard>

            {!isDemo && mine && currentState === 'Received' && (
              <BrutalCard style={{ padding: '12px 14px' }}>
                {confirmCancel ? (
                  <div role="group" aria-label={t('Cancel this report?')} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <p style={{ margin: 0, fontWeight: 700 }}>{t('Cancel this report? Only do this if it was sent by mistake or the person has left.')}</p>
                    <BrutalButton variant="danger" fullWidth disabled={cancelling} onClick={() => void doCancel()}>
                      {cancelling ? t('Cancelling…') : t('Yes, cancel it')}
                    </BrutalButton>
                    <BrutalButton variant="secondary" fullWidth disabled={cancelling} onClick={() => setConfirmCancel(false)}>
                      {t('Keep it open')}
                    </BrutalButton>
                  </div>
                ) : (
                  <BrutalButton variant="secondary" fullWidth onClick={() => setConfirmCancel(true)}>
                    {t('Cancel this report')}
                  </BrutalButton>
                )}
              </BrutalCard>
            )}

            {/* SHARE MY IMPACT Button */}
            {!mine?.cancelled && (
              <BrutalButton variant="primary" fullWidth onClick={() => void shareImpact()} style={{ fontSize: 15 }}>
                {t('SHARE MY IMPACT')}
              </BrutalButton>
            )}

            {/* Dashed Impact Summary Box */}
            {!isDemo && (
              <BrutalCard variant="dashed" style={{ padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 10, background: 'rgba(247, 243, 233, 0.94)' }}>
                <HeartIcon size={18} style={{ flexShrink: 0, color: '#0D0D0D' }} />
                <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#524C44' }}>
                  {t(summaryMessage)}
                </p>
              </BrutalCard>
            )}
          </>
        )}
      </main>

      <BottomNav mode="citizen" activeId="track" />
      <VolunteerLoginModal open={loginOpen} onClose={() => setLoginOpen(false)} />
      <CitizenMenuSheet open={menuOpen} onClose={() => setMenuOpen(false)} onOpenLogin={() => setLoginOpen(true)} />
    </MobileShell>
  );
}
