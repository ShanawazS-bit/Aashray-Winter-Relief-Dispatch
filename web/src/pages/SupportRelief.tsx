import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CitizenMenuSheet, VolunteerLoginModal } from '../components/LoginModal';
import {
  BottomNav,
  BrutalButton,
  BrutalCard,
  BrutalInput,
  BrutalToast,
  DemoBanner,
  MinusIcon,
  MobileShell,
  PlusIcon,
  SectionHeaderBox,
  TopBar,
} from '../components/ui';
import {
  getRememberedDonorProfile,
  saveDemoDonation,
  type DemoDonationItem,
} from '../lib/donations';
import { useI18n } from '../lib/i18n';

export default function SupportRelief() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { t } = useI18n();

  const initialItem: DemoDonationItem = params.get('item') === 'meal' ? 'meal' : 'blanket';
  const remembered = getRememberedDonorProfile();

  const [fullName, setFullName] = useState(remembered.fullName || 'Rahul Sharma');
  const [phone, setPhone] = useState(remembered.phone || '+91 98765 43210');
  const [item, setItem] = useState<DemoDonationItem>(initialItem);
  const [quantity, setQuantity] = useState(2);
  const [toast, setToast] = useState<string | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = fullName.trim();
    const cleanPhone = phone.trim();
    if (!cleanName) {
      setToast('Please enter your full name.');
      return;
    }
    if (cleanPhone.replace(/\D/g, '').length < 10) {
      setToast('Please enter a valid 10-digit phone number.');
      return;
    }
    const created = saveDemoDonation({
      fullName: cleanName,
      phone: cleanPhone,
      item,
      quantity,
    });
    nav(`/status/${created.id}`);
  }

  return (
    <MobileShell hasBottomNav>
      <TopBar mode="citizen" onLoginClick={() => setLoginOpen(true)} onMenuClick={() => setMenuOpen(true)} />
      <DemoBanner showRoleSwitcher={false} />
      <BrutalToast message={toast} tone="error" onDismiss={() => setToast(null)} />

      <main style={{ padding: '12px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12, flex: 1 }}>
        <SectionHeaderBox>{t('Support Winter Relief')}</SectionHeaderBox>

        <BrutalCard style={{ background: '#F6E6C2', padding: '10px 12px' }} role="note">
          <p style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>
            {t('[DEMO] Blanket and meal donations are not collected yet: nothing on this form is sent anywhere, and it stays on this phone.')}
          </p>
          <p style={{ margin: '6px 0 0', fontSize: 13, fontWeight: 600 }}>
            {t('Have surplus cooked food from an event?')}{' '}
            <Link to="/donor">{t('List it for a volunteer pickup')}</Link>
          </p>
        </BrutalCard>

        <BrutalCard>
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <span className="nb-eyebrow" style={{ color: '#0D0D0D' }}>
                {t('FULL NAME')}
              </span>
              <BrutalInput
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Rahul Sharma"
                required
                style={{ marginTop: 4 }}
              />
            </div>

            <div>
              <span className="nb-eyebrow" style={{ color: '#0D0D0D' }}>
                {t('PHONE NUMBER')}
              </span>
              <BrutalInput
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98765 43210"
                required
                style={{ marginTop: 4 }}
              />
            </div>

            <div>
              <span className="nb-eyebrow" style={{ color: '#0D0D0D', display: 'block', marginBottom: 6 }}>
                {t('DONATE ITEM')}
              </span>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10 }}>
                <button
                  type="button"
                  aria-pressed={item === 'blanket'}
                  onClick={() => setItem('blanket')}
                  className="nb-btn"
                  style={{
                    minHeight: 58,
                    padding: '8px 10px',
                    fontSize: 13.5,
                    lineHeight: 1.2,
                    background: item === 'blanket' ? 'var(--surface-cream)' : 'var(--surface-parchment)',
                    color: '#0D0D0D',
                    boxShadow: item === 'blanket' ? '3px 3px 0 #0D0D0D' : 'none',
                    borderColor: item === 'blanket' ? '#0D0D0D' : 'var(--border-dashed)',
                  }}
                >
                  {item === 'blanket' ? '✓ ' : ''}
                  {t('Blanket / Clothes')}
                </button>

                <button
                  type="button"
                  aria-pressed={item === 'meal'}
                  onClick={() => setItem('meal')}
                  className="nb-btn"
                  style={{
                    minHeight: 58,
                    padding: '8px 10px',
                    fontSize: 13.5,
                    lineHeight: 1.2,
                    background: item === 'meal' ? 'var(--surface-cream)' : 'var(--surface-parchment)',
                    color: '#0D0D0D',
                    boxShadow: item === 'meal' ? '3px 3px 0 #0D0D0D' : 'none',
                    borderColor: item === 'meal' ? '#0D0D0D' : 'var(--border-dashed)',
                  }}
                >
                  {item === 'meal' ? '✓ ' : ''}
                  {t('Sponsor a Meal')}
                </button>
              </div>
            </div>

            <div style={{ border: '2px solid #0D0D0D', borderRadius: 10, padding: '10px 12px', background: 'var(--surface-parchment)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('Quantity:')}</div>
                  <div style={{ fontSize: 14.5, fontWeight: 800 }}>
                    {quantity} {item === 'blanket' ? t('Warm Blankets') : t('Sponsored Meals')}
                  </div>
                </div>
                <div className="nb-stepper-controls">
                  <button
                    type="button"
                    className="nb-stepper-btn"
                    aria-label="Decrease quantity"
                    disabled={quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    style={{ width: 38, height: 38, minHeight: 38 }}
                  >
                    <MinusIcon size={16} />
                  </button>
                  <output aria-live="polite" style={{ minWidth: '2ch', textAlign: 'center', fontSize: 18, fontWeight: 800 }}>
                    {quantity}
                  </output>
                  <button
                    type="button"
                    className="nb-stepper-btn"
                    aria-label="Increase quantity"
                    disabled={quantity >= 100}
                    onClick={() => setQuantity((q) => Math.min(100, q + 1))}
                    style={{ width: 38, height: 38, minHeight: 38 }}
                  >
                    <PlusIcon size={16} />
                  </button>
                </div>
              </div>
            </div>

            <p className="nb-muted" style={{ margin: '2px 0 4px', fontSize: 12 }}>
              {t('Name is remembered for future tracking.')}
            </p>

            <BrutalButton type="submit" variant="primary" fullWidth style={{ fontSize: 15 }}>
              {t('SUBMIT DONATION')}
            </BrutalButton>
          </form>
        </BrutalCard>

        <BrutalCard variant="parchment" style={{ marginTop: 'auto', padding: '10px 12px', textAlign: 'center' }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#0D0D0D' }}>
            {t('Preview only: donations will be matched to shelter needs')}
          </span>
        </BrutalCard>
      </main>

      <BottomNav mode="citizen" activeId="home" />
      <VolunteerLoginModal open={loginOpen} onClose={() => setLoginOpen(false)} />
      <CitizenMenuSheet open={menuOpen} onClose={() => setMenuOpen(false)} onOpenLogin={() => setLoginOpen(true)} />
    </MobileShell>
  );
}
