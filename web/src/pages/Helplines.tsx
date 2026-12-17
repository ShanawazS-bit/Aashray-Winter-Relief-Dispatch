import { useEffect, useState } from 'react';
import { CitizenMenuSheet, VolunteerLoginModal } from '../components/LoginModal';
import {
  BottomNav,
  BrutalCard,
  DemoBanner,
  MobileShell,
  PhoneAlertIcon,
  PhoneCallIcon,
  SectionHeaderBox,
  TopBar,
} from '../components/ui';
import { getConfig } from '../lib/api';
import { CHILDLINE, EMERGENCY } from '../lib/config';
import { useI18n } from '../lib/i18n';

export default function Helplines() {
  const { t } = useI18n();
  const [emergencyNum, setEmergencyNum] = useState(EMERGENCY);
  const [loginOpen, setLoginOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    void getConfig()
      .then((cfg) => {
        if (cfg.emergencyNumber) setEmergencyNum(cfg.emergencyNumber);
      })
      .catch(() => {
        /* fallback to static 112 */
      });
  }, []);

  const helplines = [
    {
      number: emergencyNum,
      title: 'Emergency (Police / Fire / Ambulance)',
      desc: 'Unresponsive person, injury, immediate danger, or urgent police assistance.',
      accent: 'var(--bg-terracotta)',
      text: '#FFFFFF',
    },
    {
      number: CHILDLINE,
      title: 'Childline',
      desc: 'Children alone in the cold, minors at risk, or suspected trafficking.',
      accent: 'var(--accent-sand)',
      text: '#0D0D0D',
    },
    {
      number: '181',
      title: "Women's Helpline",
      desc: '24/7 support and emergency shelter assistance for women in distress.',
      accent: 'var(--accent-pine)',
      text: '#FFFFFF',
    },
    {
      number: '108',
      title: 'Medical',
      desc: 'Free ambulance & emergency medical response.',
      accent: 'var(--accent-emerald)',
      text: '#FFFFFF',
    },
  ];

  return (
    <MobileShell hasBottomNav>
      <TopBar mode="citizen" onLoginClick={() => setLoginOpen(true)} onMenuClick={() => setMenuOpen(true)} />
      <DemoBanner showRoleSwitcher={false} />

      <main style={{ padding: '12px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <SectionHeaderBox>{t('Helplines')}</SectionHeaderBox>

        <BrutalCard variant="parchment" style={{ borderColor: 'var(--bg-terracotta)' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <PhoneAlertIcon size={22} style={{ flexShrink: 0, color: 'var(--bg-terracotta)', marginTop: 2 }} />
            <p style={{ margin: 0, fontSize: 13.5, fontWeight: 700, color: 'var(--ink-black)' }}>
              {t('If someone is unresponsive, injured or in danger, call now. This app is not an emergency service.')}
            </p>
          </div>
        </BrutalCard>

        {helplines.map((h) => (
          <a
            key={h.number}
            href={`tel:${h.number}`}
            className="nb-card"
            style={{
              textDecoration: 'none',
              color: 'var(--ink-black)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '14px',
            }}
          >
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 17, fontWeight: 800 }}>
                {h.number} • {t(h.title)}
              </div>
              <p className="nb-muted" style={{ margin: '4px 0 0' }}>
                {t(h.desc)}
              </p>
            </div>
            <span
              className="nb-btn"
              style={{
                background: h.accent,
                color: h.text,
                minWidth: 74,
                padding: '8px 12px',
                flexShrink: 0,
              }}
            >
              <PhoneCallIcon size={16} />
              <span>{t('Call')}</span>
            </span>
          </a>
        ))}
      </main>

      <BottomNav mode="citizen" activeId="helplines" />
      <VolunteerLoginModal open={loginOpen} onClose={() => setLoginOpen(false)} />
      <CitizenMenuSheet open={menuOpen} onClose={() => setMenuOpen(false)} onOpenLogin={() => setLoginOpen(true)} />
    </MobileShell>
  );
}
