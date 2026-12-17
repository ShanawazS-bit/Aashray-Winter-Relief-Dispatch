import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getDevIdentity, setDevIdentity, type DevIdentity, type Role } from '../../lib/auth';
import { AUTH_MODE } from '../../lib/config';
import { useI18n } from '../../lib/i18n';

export type DevSwitchRole = 'public' | Role;

const DEFAULT_IDENTITIES: Record<Role, DevIdentity> = {
  volunteer: { user: 'vol-fake-asha', role: 'volunteer' },
  donor: { user: 'donor-fake-1', role: 'donor' },
  caretaker: { user: 'care-fake-1', role: 'caretaker', shelter: 'shelter-fake-01' },
  coordinator: { user: 'coord-fake-1', role: 'coordinator' },
};

const ROLE_ROUTE: Record<DevSwitchRole, string> = {
  public: '/',
  volunteer: '/volunteer',
  donor: '/donor',
  caretaker: '/caretaker',
  coordinator: '/coordinator',
};

export interface DemoBannerProps {
  /** Compact role-switcher dropdown (shown on staff views or when enabled). */
  showRoleSwitcher?: boolean;
  onRoleChange?: (role: DevSwitchRole) => void;
}

/** Slim demo bar directly below TopBar in dev mode. */
export function DemoBanner({ showRoleSwitcher = false, onRoleChange }: DemoBannerProps) {
  const { t } = useI18n();
  const nav = useNavigate();
  const [role, setRole] = useState<DevSwitchRole>(() => getDevIdentity()?.role ?? 'public');

  if (AUTH_MODE !== 'dev') return null;

  function handleChange(next: DevSwitchRole) {
    setRole(next);
    if (next === 'public') {
      setDevIdentity(null);
    } else {
      setDevIdentity(DEFAULT_IDENTITIES[next]);
    }
    if (onRoleChange) {
      onRoleChange(next);
    } else {
      nav(ROLE_ROUTE[next]);
    }
  }

  return (
    <div
      className="nb-demobar"
      role="region"
      aria-label="Demo mode notice"
      style={{ justifyContent: showRoleSwitcher ? 'space-between' : 'center' }}
    >

      {showRoleSwitcher && (
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, fontWeight: 700, fontSize: 12 }}>
          <span>{t('Role:')}</span>
          <select
            aria-label="Switch dev role"
            value={role}
            onChange={(e) => handleChange(e.target.value as DevSwitchRole)}
          >
            <option value="public">public</option>
            <option value="volunteer">volunteer</option>
            <option value="donor">donor</option>
            <option value="caretaker">caretaker</option>
            <option value="coordinator">coordinator</option>
          </select>
        </label>
      )}
    </div>
  );
}
