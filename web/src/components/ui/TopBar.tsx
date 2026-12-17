import { Link } from 'react-router-dom';
import { LangToggle, useI18n } from '../../lib/i18n';
import { MenuIcon, UsersIcon } from './Icons';

export function AshrayBrand() {
  return (
    <span className="nb-brand">
      <img src="/assets/logo.png" alt="" className="nb-brand-mark" />
      <span className="nb-logo-wrap">
        <img src="/assets/ashray-logo.png" alt="आश्रय Ashray" className="nb-logo" />
      </span>
    </span>
  );
}

export interface TopBarProps {
  mode?: 'citizen' | 'staff';
  onDuty?: boolean;
  onToggleDuty?: () => void;
  buddyActive?: boolean;
  onBuddyClick?: () => void;
  roleLabel?: string;
  onMenuClick?: () => void;
  onLoginClick?: () => void;
  loginTo?: string;
}

export function TopBar({
  mode = 'citizen',
  onDuty = true,
  onToggleDuty,
  buddyActive = false,
  onBuddyClick,
  roleLabel,
  onMenuClick,
  onLoginClick,
  loginTo = '/staff',
}: TopBarProps) {
  const { t } = useI18n();

  return (
    <header className="nb-topbar">
      <Link to="/" aria-label="Ashray Home" className="nb-brand">
        <AshrayBrand />
      </Link>

      <div className="nb-topbar-actions">
        <LangToggle className="nb-pill" />

        {mode === 'citizen' ? (
          onLoginClick ? (
            <button type="button" className="nb-pill" onClick={onLoginClick}>
              {t('Volunteer Login')}
            </button>
          ) : (
            <Link to={loginTo} className="nb-pill">
              {t('Volunteer Login')}
            </Link>
          )
        ) : (
          <>
            {onToggleDuty ? (
              <button
                type="button"
                className={`nb-pill ${onDuty ? 'nb-pill--emerald' : ''}`}
                onClick={onToggleDuty}
              >
                <span>•</span>
                <span>{t('ON-DUTY')}</span>
              </button>
            ) : (
              roleLabel && <span className="nb-pill nb-pill--pine">{roleLabel.toUpperCase()}</span>
            )}
            {onBuddyClick && (
              <button type="button" className={`nb-pill ${buddyActive ? 'nb-pill--sand' : ''}`} onClick={onBuddyClick}>
                <UsersIcon size={13} />
                <span>{t('BUDDY TEAM')}</span>
              </button>
            )}
          </>
        )}

        {onMenuClick && (
          <button
            type="button"
            aria-label="Menu"
            onClick={onMenuClick}
            style={{
              background: 'transparent',
              border: 0,
              boxShadow: 'none',
              padding: '4px',
              margin: 0,
              minHeight: 36,
              minWidth: 36,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--ink-black)',
              cursor: 'pointer',
            }}
          >
            <MenuIcon size={24} />
          </button>
        )}
      </div>
    </header>
  );
}
