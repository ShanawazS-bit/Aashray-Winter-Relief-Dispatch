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
import { getDemoBlanketsTotal } from '../lib/donations';
import { useI18n } from '../lib/i18n';

const DEMO_LEADERBOARD = [
  { rank: 1, name: 'Rahul S.', pts: 80, badge: 'Blanket & Meal Hero' },
  { rank: 2, name: 'Priya M.', pts: 60, badge: 'Shelter Supporter' },
  { rank: 3, name: 'Vikram K.', pts: 45, badge: 'Food Rescue Partner' },
  { rank: 4, name: 'Ananya D.', pts: 30, badge: 'Winter Volunteer' },
  { rank: 5, name: 'Karan R.', pts: 20, badge: 'Community Donor' },
  { rank: 6, name: 'Meera T.', pts: 18, badge: 'Warm Coat Donor' },
  { rank: 7, name: 'Arjun N.', pts: 15, badge: 'Meal Sponsor' },
  { rank: 8, name: 'Sneha P.', pts: 12, badge: 'Shelter Helper' },
  { rank: 9, name: 'Rohan B.', pts: 10, badge: 'Night Watch Ally' },
  { rank: 10, name: 'Divya G.', pts: 8, badge: 'First Warm Night' },
  { rank: 11, name: 'Kabir V.', pts: 6, badge: 'Community Donor' },
  { rank: 12, name: 'Nisha R.', pts: 5, badge: 'Community Donor' },
];

const LEADERBOARD_PAGE_SIZE = 5;

export default function Home() {
  const nav = useNavigate();
  const { t } = useI18n();
  const [loginOpen, setLoginOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportSheetOpen, setReportSheetOpen] = useState(false);
  const [leaderPage, setLeaderPage] = useState(0);

  const blanketsCount = getDemoBlanketsTotal();
  const totalPages = Math.ceil(DEMO_LEADERBOARD.length / LEADERBOARD_PAGE_SIZE);
  const visibleLeaders = DEMO_LEADERBOARD.slice(
    leaderPage * LEADERBOARD_PAGE_SIZE,
    (leaderPage + 1) * LEADERBOARD_PAGE_SIZE,
  );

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

        {/* Single-line Demo Impact Stats Card */}
        <BrutalCard style={{ padding: '10px 10px', textAlign: 'center' }}>
          <p style={{ margin: 0, fontSize: '12.5px', fontWeight: 700, color: '#0D0D0D', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {blanketsCount} {t('blankets delivered this week')} •  {t('24 shelters active')}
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
              {t('Live bed counts & drop-offs')}
            </span>
          </Link>
        </div>

        {/* Donor Leaderboard (Opt-In) Card — 5 vertical rows + pagination */}
        <BrutalCard style={{ padding: '12px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span aria-hidden="true"></span>
              <strong style={{ fontSize: '15px', fontWeight: 800 }}>{t('Donor Leaderboard (Opt-In)')}</strong>
            </div>
            <span className="nb-chip" style={{ fontSize: 10 }}>
              {leaderPage + 1} / {totalPages}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {visibleLeaders.map((row) => (
              <div
                key={row.rank}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '7px 10px',
                  border: '2px solid #0D0D0D',
                  borderRadius: 8,
                  background: row.rank === 1 ? '#F6E6C2' : '#EFE7D6',
                  fontSize: '13px',
                  fontWeight: 700,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span style={{ fontWeight: 800, minWidth: '2ch' }}>{row.rank}.</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.name}</span>
                </div>
                <span className="nb-chip" style={{ flexShrink: 0 }}>
                  {row.pts} pts
                </span>
              </div>
            ))}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginTop: 10,
            }}
          >
            <button
              type="button"
              className="nb-pill"
              disabled={leaderPage === 0}
              onClick={() => setLeaderPage((p) => Math.max(0, p - 1))}
              style={{ opacity: leaderPage === 0 ? 0.45 : 1, cursor: leaderPage === 0 ? 'not-allowed' : 'pointer' }}
            >
              ← Prev
            </button>
            <span className="nb-muted" style={{ fontSize: 11.5, fontWeight: 700 }}>
              Page {leaderPage + 1} of {totalPages}
            </span>
            <button
              type="button"
              className="nb-pill"
              disabled={leaderPage >= totalPages - 1}
              onClick={() => setLeaderPage((p) => Math.min(totalPages - 1, p + 1))}
              style={{ opacity: leaderPage >= totalPages - 1 ? 0.45 : 1, cursor: leaderPage >= totalPages - 1 ? 'not-allowed' : 'pointer' }}
            >
              Next →
            </button>
          </div>
        </BrutalCard>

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
