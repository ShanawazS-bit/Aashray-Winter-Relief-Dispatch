import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CitizenMenuSheet, VolunteerLoginModal } from '../components/LoginModal';
import { ReportFlow } from '../components/ReportFlow';
import {
  BlanketClothesIcon,
  BottomNav,
  BrutalButton,
  BrutalCard,
  DemoBanner,
  MealBowlIcon,
  MobileShell,
  ShelterHeartIcon,
  TiffinIcon,
  TopBar,
} from '../components/ui';
import { useI18n } from '../lib/i18n';

export default function Home() {
  const nav = useNavigate();
  const { t } = useI18n();
  const [loginOpen, setLoginOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportSheetOpen, setReportSheetOpen] = useState(false);


  return (
    <MobileShell showArtBg hasBottomNav>
      <TopBar
        mode="citizen"
        onLoginClick={() => setLoginOpen(true)}
        onMenuClick={() => setMenuOpen(true)}
      />
      <DemoBanner showRoleSwitcher={false} />

      <main
        style={{
          padding: '12px 14px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '11px',
          flex: 1,
        }}
      >
        {/* Hero Card */}
        <BrutalCard style={{ background: '#EDDBBB', padding: '14px 14px 14px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
          <img
            src="/assets/helper-icon.png"
            alt=""
            aria-hidden="true"
            style={{
              width: '100%',
              maxWidth: '220px',
              height: 'auto',
              maxHeight: '132px',
              objectFit: 'contain',
              userSelect: 'none',
              display: 'block',
            }}
          />
          <BrutalButton
            variant="primary"
            fullWidth
            onClick={() => setReportSheetOpen(true)}
            style={{
              color: '#0D0D0D',
              fontSize: '21px',
              fontWeight: 800,
              lineHeight: 1.15,
              letterSpacing: '-0.02em',
              minHeight: '72px',
              padding: '14px 18px',
              boxShadow: '4px 4px 0 #0D0D0D',
            }}
          >
            {t('Report Someone in the Cold')}
          </BrutalButton>
          <p
            style={{
              margin: 0,
              textAlign: 'center',
              fontSize: '12.5px',
              fontWeight: 600,
              color: '#0D0D0D',
              lineHeight: 1.35,
            }}
          >
            {t('Take a photo')} • {t('Answer 4 quick taps')} •  {t('Automatic GPS')}
          </p>
        </BrutalCard>

        {/* 2x2 Equal-Height Action Grid */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
            gap: '11px',
            alignItems: 'stretch',
          }}
        >
          <button
            type="button"
            className="nb-card nb-btn--secondary"
            onClick={() => nav('/support?item=blanket')}
            style={{
              margin: 0,
              padding: '13px 10px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              minHeight: '124px',
              textAlign: 'center',
              cursor: 'pointer',
              boxShadow: '4px 4px 0 #0D0D0D',
            }}
          >
            <BlanketClothesIcon size={42} />
            <span style={{ fontSize: '14.5px', fontWeight: 800, lineHeight: 1.2, color: '#0D0D0D' }}>
              {t('Donate Blanket / Clothes')}
            </span>
          </button>

          <button
            type="button"
            className="nb-card nb-btn--secondary"
            onClick={() => nav('/support?item=meal')}
            style={{
              margin: 0,
              padding: '13px 10px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '5px',
              minHeight: '124px',
              textAlign: 'center',
              cursor: 'pointer',
              boxShadow: '4px 4px 0 #0D0D0D',
            }}
          >
            <MealBowlIcon size={42} />
            <span style={{ fontSize: '14.5px', fontWeight: 800, lineHeight: 1.2, color: '#0D0D0D' }}>
              {t('Sponsor a Meal')}
            </span>
            <span style={{ fontSize: '11.5px', fontWeight: 600, color: '#524C44', lineHeight: 1.2 }}>
              {t('Breakfast / Lunch / Dinner')}
            </span>
          </button>

          <button
            type="button"
            className="nb-card nb-btn--secondary"
            onClick={() => nav('/donor')}
            style={{
              margin: 0,
              padding: '13px 10px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '5px',
              minHeight: '124px',
              textAlign: 'center',
              cursor: 'pointer',
              boxShadow: '4px 4px 0 #0D0D0D',
            }}
          >
            <TiffinIcon size={42} />
            <span style={{ fontSize: '14.5px', fontWeight: 800, lineHeight: 1.2, color: '#0D0D0D' }}>
              {t('Report Leftover Wedding Food')}
            </span>
            <span style={{ fontSize: '11.5px', fontWeight: 600, color: '#524C44', lineHeight: 1.2 }}>
              {t('Slots for volunteer pickup')}
            </span>
          </button>

          <Link
            to="/map"
            className="nb-card"
            style={{
              padding: '13px 10px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '5px',
              minHeight: '124px',
              textAlign: 'center',
              textDecoration: 'none',
              color: '#0D0D0D',
            }}
          >
            <ShelterHeartIcon size={42} />
            <span style={{ fontSize: '14.5px', fontWeight: 800, lineHeight: 1.2, color: '#0D0D0D' }}>
              {t('Shelters & Wishlist')}
            </span>
            <span style={{ fontSize: '11.5px', fontWeight: 600, color: '#524C44', lineHeight: 1.2 }}>
              {t('Sample shelters (demo data)')}
            </span>
          </Link>
        </div>

        {/* Emergency Disclaimer Footer */}

      </main>

      <BottomNav mode="citizen" activeId="home" />

      <VolunteerLoginModal open={loginOpen} onClose={() => setLoginOpen(false)} />
      <CitizenMenuSheet
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        onOpenLogin={() => setLoginOpen(true)}
      />

      {reportSheetOpen && (
        <div
          className="nb-backdrop nb-backdrop--sheet"
          role="dialog"
          aria-modal="true"
          aria-label={t('Report Someone in the Cold')}
          onClick={() => setReportSheetOpen(false)}
        >
          <div
            className="nb-sheet"
            style={{
              background: 'var(--surface-parchment)',
              padding: 0,
              height: '96dvh',
              maxHeight: '96dvh',
              overflowY: 'auto',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <ReportFlow onClose={() => setReportSheetOpen(false)} />
          </div>
        </div>
      )}
    </MobileShell>
  );
}
