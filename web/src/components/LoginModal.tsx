import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { cognito, currentRoles, logout, setDevIdentity, type DevIdentity, type Role } from '../lib/auth';
import { AUTH_MODE } from '../lib/config';
import { useI18n } from '../lib/i18n';
import { BottomSheet, BrutalButton, BrutalInput, BrutalModal, BrutalSelect } from './ui';

const HOME: Record<Role, string> = {
  volunteer: '/volunteer',
  coordinator: '/coordinator',
  caretaker: '/caretaker',
  donor: '/donor',
};

export const DEV_USERS: (DevIdentity & { label: string })[] = [
  { label: '[FAKE] Asha (verified volunteer)', user: 'vol-fake-asha', role: 'volunteer' },
  { label: '[FAKE] Ravi (verified volunteer)', user: 'vol-fake-ravi', role: 'volunteer' },
  { label: '[FAKE] NGO Partner Van (verified vehicle)', user: 'vol-fake-van', role: 'volunteer' },
  { label: '[FAKE] New signup (not approved)', user: 'vol-fake-new', role: 'volunteer' },
  { label: '[FAKE] Coordinator', user: 'coord-fake-1', role: 'coordinator' },
  { label: '[FAKE] Caretaker, Morabadi Shelter', user: 'care-fake-1', role: 'caretaker', shelter: 'shelter-fake-01' },
  { label: '[FAKE] Caretaker, Namkum Rain Basera', user: 'care-fake-2', role: 'caretaker', shelter: 'shelter-fake-02' },
  { label: '[FAKE] Caretaker, Lalpur Shelter', user: 'care-fake-3', role: 'caretaker', shelter: 'shelter-fake-03' },
  { label: '[FAKE] Caretaker, Namkum hunger spot', user: 'care-fake-4', role: 'caretaker', shelter: 'hunger-fake-01' },
  { label: '[FAKE] Caterer (food donor)', user: 'donor-fake-1', role: 'donor' },
];

export function VolunteerLoginModal({ open, onClose, preferredRole }: { open: boolean; onClose: () => void; preferredRole?: Role }) {
  const nav = useNavigate();
  const { t } = useI18n();
  const [roles, setRoles] = useState<Role[]>([]);

  useEffect(() => {
    if (open) void currentRoles().then(setRoles);
  }, [open]);

  if (roles.length > 0) {
    return (
      <BrutalModal open={open} onClose={onClose} badge="SESSION" title={t('Signed in')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {roles.map((r) => (
            <BrutalButton
              key={r}
              variant="primary"
              fullWidth
              onClick={() => {
                onClose();
                nav(HOME[r]);
              }}
            >
              Open {r} view
            </BrutalButton>
          ))}
          <BrutalButton
            variant="secondary"
            fullWidth
            onClick={async () => {
              await logout();
              setRoles([]);
            }}
          >
            {t('Sign out')}
          </BrutalButton>
        </div>
      </BrutalModal>
    );
  }

  if (AUTH_MODE === 'dev') {
    const filtered = preferredRole ? DEV_USERS.filter((u) => u.role === preferredRole) : DEV_USERS;
    return (
      <BrutalModal open={open} onClose={onClose} badge="DEV AUTH" title={t('Volunteer Login')}>
        <p className="nb-muted" style={{ marginTop: 0 }}>
          Local dev mode: pick a fake identity to set <code>x-dev-user</code> &amp; <code>x-dev-role</code>.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '55dvh', overflowY: 'auto', paddingRight: 2 }}>
          {filtered.map((u) => (
            <BrutalButton
              key={u.user}
              variant="secondary"
              fullWidth
              style={{ justifyContent: 'flex-start', textAlign: 'left', fontSize: 13 }}
              onClick={() => {
                setDevIdentity(u);
                onClose();
                nav(HOME[u.role]);
              }}
            >
              {u.label}
            </BrutalButton>
          ))}
        </div>
      </BrutalModal>
    );
  }

  return <CognitoModalForm open={open} onClose={onClose} defaultSignupRole={preferredRole === 'donor' ? 'donor' : 'volunteer'} onSignedIn={() => void currentRoles().then(setRoles)} />;
}

function CognitoModalForm({
  open,
  onClose,
  defaultSignupRole,
  onSignedIn,
}: {
  open: boolean;
  onClose: () => void;
  defaultSignupRole: 'volunteer' | 'donor';
  onSignedIn: () => void;
}) {
  const [mode, setMode] = useState<'in' | 'up' | 'confirm'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [signupRole, setSignupRole] = useState<'volunteer' | 'donor'>(defaultSignupRole);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'in') {
        await cognito.signIn({ username: email, password });
        onSignedIn();
      } else if (mode === 'up') {
        await cognito.signUp({
          username: email,
          password,
          options: { userAttributes: { email, given_name: name, 'custom:signupRole': signupRole } },
        });
        setMode('confirm');
      } else {
        await cognito.confirmSignUp({ username: email, confirmationCode: code });
        setMode('in');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <BrutalModal
      open={open}
      onClose={onClose}
      badge="VERIFICATION"
      title={mode === 'up' ? 'Create account' : mode === 'confirm' ? 'Confirm email' : 'Staff Sign In'}
    >
      <form onSubmit={submit}>
        <BrutalInput label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
        {mode !== 'confirm' && (
          <BrutalInput
            label="Password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete={mode === 'up' ? 'new-password' : 'current-password'}
          />
        )}
        {mode === 'up' && (
          <>
            <BrutalInput label="First name" value={name} onChange={(e) => setName(e.target.value)} required />
            <BrutalSelect label="I want to" value={signupRole} onChange={(e) => setSignupRole(e.target.value as 'volunteer' | 'donor')}>
              <option value="volunteer">Volunteer on runs</option>
              <option value="donor">List surplus food (donor)</option>
            </BrutalSelect>
          </>
        )}
        {mode === 'confirm' && (
          <BrutalInput label="Code from email" value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" />
        )}
        {error && (
          <p className="error" style={{ fontSize: 13 }}>
            {error}
          </p>
        )}
        <BrutalButton type="submit" variant="primary" fullWidth disabled={busy} style={{ marginTop: 8 }}>
          {busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Confirm'}
        </BrutalButton>
      </form>
      <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600 }}>
        {mode === 'in' ? (
          <button type="button" className="link" onClick={() => setMode('up')}>
            New volunteer or food donor? Sign up
          </button>
        ) : (
          <button type="button" className="link" onClick={() => setMode('in')}>
            Back to sign in
          </button>
        )}
      </div>
    </BrutalModal>
  );
}

export function CitizenMenuSheet({ open, onClose, onOpenLogin }: { open: boolean; onClose: () => void; onOpenLogin: () => void }) {
  const { t } = useI18n();
  return (
    <BottomSheet open={open} onClose={onClose} title="Ashray (आश्रय)">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <Link to="/report" className="nb-btn nb-btn--primary nb-btn--full" onClick={onClose}>
          {t('Report Someone in the Cold')}
        </Link>
        <Link to="/track" className="nb-btn nb-btn--secondary nb-btn--full" onClick={onClose}>
          {t('Track')}
        </Link>
        <Link to="/helplines" className="nb-btn nb-btn--secondary nb-btn--full" onClick={onClose}>
          {t('Helplines')}
        </Link>
        <Link to="/map" className="nb-btn nb-btn--secondary nb-btn--full" onClick={onClose}>
          {t('Shelters & Wishlist')}
        </Link>
        <BrutalButton
          variant="pine"
          fullWidth
          onClick={() => {
            onClose();
            onOpenLogin();
          }}
        >
          {t('Volunteer Login')} / Staff Portal
        </BrutalButton>
      </div>
    </BottomSheet>
  );
}
