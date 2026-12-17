import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CitizenMenuSheet, VolunteerLoginModal } from '../components/LoginModal';
import {
  BottomNav,
  BrutalButton,
  BrutalCard,
  BrutalModal,
  BrutalToast,
  DemoBanner,
  MobileShell,
  SectionHeaderBox,
  TopBar,
} from '../components/ui';
import { getCitizenReports } from '../lib/api';
import { getDemoDonations, getRememberedDonorProfile } from '../lib/donations';
import { useI18n } from '../lib/i18n';

export default function Track() {
  const nav = useNavigate();
  const { t } = useI18n();
  const remembered = getRememberedDonorProfile();

  const [phone, setPhone] = useState(remembered.phone || '+91 98765 43210');
  const [otpOpen, setOtpOpen] = useState(false);
  const [digits, setDigits] = useState<string[]>(['4', '1', '2', '8']);
  const [verifiedPhone, setVerifiedPhone] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const otpRefs = useRef<(HTMLInputElement | null)[]>([]);
  const reports = getCitizenReports();
  const donations = getDemoDonations();

  function openVerification(e: React.FormEvent) {
    e.preventDefault();
    if (phone.replace(/\D/g, '').length < 10) {
      setToast('Enter a valid 10-digit phone number.');
      return;
    }
    setOtpOpen(true);
  }

  function handleDigitChange(index: number, raw: string) {
    const d = raw.replace(/\D/g, '').slice(-1);
    setDigits((prev) => {
      const next = [...prev];
      next[index] = d;
      return next;
    });
    if (d && index < 3) {
      otpRefs.current[index + 1]?.focus();
    }
  }

  function handleDigitKeyDown(index: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
    }
  }

  function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    setOtpOpen(false);
    setVerifiedPhone(phone.trim());
    const cleanTarget = phone.replace(/\D/g, '').slice(-10);
    const match = donations.find((d) => d.phone.replace(/\D/g, '').slice(-10) === cleanTarget);
    if (match) {
      nav(`/status/${match.id}`);
    } else if (donations.length > 0) {
      nav(`/status/${donations[0]!.id}`);
    } else if (reports.length > 0) {
      nav(`/status/${reports[0]!.reportId}`);
    } else {
      setToast('Mock OTP verified. No saved donations or reports on this device yet.');
    }
  }

  return (
    <MobileShell hasBottomNav>
      <TopBar mode="citizen" onLoginClick={() => setLoginOpen(true)} onMenuClick={() => setMenuOpen(true)} />
      <DemoBanner showRoleSwitcher={false} />
      <BrutalToast message={toast} tone="neutral" onDismiss={() => setToast(null)} />

      <main style={{ padding: '12px 16px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <SectionHeaderBox>{t('Track My Donation')}</SectionHeaderBox>

        {/* Phone Lookup Row matching Screen 2 mockup */}
        <form
          onSubmit={openVerification}
          style={{ display: 'flex', alignItems: 'center', gap: 8 }}
        >
          <input
            type="tel"
            inputMode="tel"
            aria-label={t('PHONE NUMBER')}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+91 98765 43210"
            style={{
              flex: 1,
              marginTop: 0,
              background: 'var(--surface-cream)',
              borderRadius: 10,
              boxShadow: '2px 2px 0 #0D0D0D',
            }}
          />
          <BrutalButton type="submit" variant="primary" style={{ minWidth: 82, flexShrink: 0 }}>
            {t('Track')}
          </BrutalButton>
        </form>

        {verifiedPhone && (
          <BrutalCard variant="parchment" style={{ padding: '10px 12px' }}>
            <span className="nb-pill nb-pill--emerald">✓ Verified {verifiedPhone}</span>
          </BrutalCard>
        )}

        {/* Saved Citizen Reports (live backend tracking) */}
        <div>
          <span className="nb-chip" style={{ marginBottom: 8 }}>
            {t('Your recent reports')} ({reports.length})
          </span>
          {reports.length === 0 ? (
            <BrutalCard style={{ textAlign: 'center', padding: '14px' }}>
              <p className="nb-muted" style={{ margin: 0 }}>
                {t('No citizen reports saved on this device yet.')}
              </p>
            </BrutalCard>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {reports.map((r) => (
                <BrutalCard
                  key={r.reportId}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '12px 14px' }}
                >
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 14 }}>
                      {t('Report from')} {new Date(r.createdAt).toLocaleTimeString()}
                    </div>
                    <div className="nb-muted">
                      ID: <code>{r.reportId.slice(0, 8)}</code>
                    </div>
                  </div>
                  <Link to={`/status/${r.reportId}`} className="nb-btn nb-btn--success" style={{ padding: '8px 14px' }}>
                    {t('Track')}
                  </Link>
                </BrutalCard>
              ))}
            </div>
          )}
        </div>

        {/* Saved Demo Donations */}
        {donations.length > 0 && (
          <div>
            <span className="nb-chip" style={{ marginBottom: 8 }}>
              {t('DEMO DONATIONS')} ({donations.length})
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {donations.map((d) => (
                <BrutalCard
                  key={d.id}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '12px 14px' }}
                >
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 14 }}>
                      {d.quantity} {d.item === 'blanket' ? t('Warm Blankets') : t('Sponsored Meals')}
                    </div>
                    <div className="nb-muted">
                      {d.fullName} · {new Date(d.createdAt).toLocaleTimeString()}
                    </div>
                  </div>
                  <Link to={`/status/${d.id}`} className="nb-btn nb-btn--pine" style={{ padding: '8px 14px' }}>
                    {t('View')}
                  </Link>
                </BrutalCard>
              ))}
            </div>
          </div>
        )}
      </main>

      {/* Mock OTP Modal matching Screen 2 mockup */}
      <BrutalModal open={otpOpen} onClose={() => setOtpOpen(false)} badge={t('VERIFICATION')}>
        <form onSubmit={handleVerify} style={{ textAlign: 'center' }}>
          <h2 style={{ fontSize: 21, fontWeight: 800, margin: '4px 0 4px' }}>{t('Enter Mock OTP')}</h2>
          <p className="nb-muted" style={{ margin: '0 0 16px' }}>
            {t('Any code works • Demo mode')}
          </p>

          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, marginBottom: 16 }}>
            {digits.map((digit, i) => (
              <input
                key={i}
                ref={(el) => {
                  otpRefs.current[i] = el;
                }}
                type="text"
                inputMode="numeric"
                maxLength={1}
                aria-label={`OTP digit ${i + 1}`}
                value={digit}
                onChange={(e) => handleDigitChange(i, e.target.value)}
                onKeyDown={(e) => handleDigitKeyDown(i, e)}
                style={{
                  width: 52,
                  height: 54,
                  margin: 0,
                  padding: 0,
                  textAlign: 'center',
                  fontSize: 22,
                  fontWeight: 800,
                  borderRadius: 10,
                  border: '2px solid #0D0D0D',
                  background: '#EDDBBB',
                }}
              />
            ))}
          </div>

          <BrutalButton type="submit" variant="primary" fullWidth style={{ fontSize: 15 }}>
            {t('VERIFY')}
          </BrutalButton>

          <p className="nb-muted" style={{ margin: '12px 0 0', fontSize: 12 }}>
            {t('Demo mode — No real SMS sent')}
          </p>
        </form>
      </BrutalModal>

      <BottomNav mode="citizen" activeId="track" />
      <VolunteerLoginModal open={loginOpen} onClose={() => setLoginOpen(false)} />
      <CitizenMenuSheet open={menuOpen} onClose={() => setMenuOpen(false)} onOpenLogin={() => setLoginOpen(true)} />
    </MobileShell>
  );
}
