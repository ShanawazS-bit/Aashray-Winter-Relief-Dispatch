import { useState } from 'react';
import { CitizenMenuSheet, VolunteerLoginModal } from '../components/LoginModal';
import {
  BottomNav,
  BrutalButton,
  BrutalCard,
  DemoBanner,
  MapPinIcon,
  MobileShell,
  SectionHeaderBox,
  TopBar,
} from '../components/ui';
import { useI18n } from '../lib/i18n';

// shortcut: fixed [FAKE] sample counts, not the live stock caretakers set; upgrade with a public names-and-counts endpoint.
const DEMO_SHELTERS = [
  { name: 'Morabadi Night Shelter', area: 'Ranchi North', beds: 6, bulkMeals: true },
  { name: 'Namkum Rain Basera', area: 'Ranchi South-East', beds: 4, bulkMeals: true },
  { name: 'Lalpur Winter Shelter', area: 'Ranchi Central', beds: 2, bulkMeals: false },
  { name: 'Main Road Blanket Depot', area: 'Ranchi Central', beds: 20, bulkMeals: false, type: 'Blankets' },
  { name: 'Sakchi Night Shelter', area: 'Jamshedpur', beds: 5, bulkMeals: false },
];

export default function CitizenMap() {
  const { t } = useI18n();
  const [loginOpen, setLoginOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <MobileShell hasBottomNav>
      <TopBar mode="citizen" onLoginClick={() => setLoginOpen(true)} onMenuClick={() => setMenuOpen(true)} />
      <DemoBanner showRoleSwitcher={false} />

      <main style={{ padding: '12px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <SectionHeaderBox>{t('Shelters & Wishlist')}</SectionHeaderBox>

        <BrutalCard variant="parchment">
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
            <MapPinIcon size={20} style={{ flexShrink: 0, color: 'var(--accent-pine)', marginTop: 2 }} />
            <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>
              {t('You will only see whether help is on the way. Nobody can use this app to find where a person is.')}
            </p>
          </div>
        </BrutalCard>

        <p className="nb-muted" style={{ margin: 0, fontSize: 12.5, fontWeight: 700 }}>
          {t('Sample data for the demo: these shelters and counts are not real.')}
        </p>

        {DEMO_SHELTERS.map((s) => (
          <BrutalCard key={s.name} style={{ padding: '13px 14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: 15 }}>[FAKE] {s.name}</div>
                <div className="nb-muted">{s.area}</div>
              </div>
              <span className="nb-pill nb-pill--emerald">
                {s.beds} {s.type ?? 'beds'}
              </span>
            </div>
            {s.bulkMeals && (
              <div style={{ marginTop: 8 }}>
                <span className="nb-chip">Kitchen accepts bulk meals</span>
              </div>
            )}
          </BrutalCard>
        ))}

        <BrutalButton variant="pine" fullWidth onClick={() => setLoginOpen(true)}>
          {t('Staff Login')} / Live Dispatch Map
        </BrutalButton>
      </main>

      <BottomNav mode="citizen" activeId="map" />
      <VolunteerLoginModal open={loginOpen} onClose={() => setLoginOpen(false)} />
      <CitizenMenuSheet open={menuOpen} onClose={() => setMenuOpen(false)} onOpenLogin={() => setLoginOpen(true)} />
    </MobileShell>
  );
}
