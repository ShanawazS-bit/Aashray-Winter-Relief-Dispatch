import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  BottomNav,
  BrutalButton,
  BrutalCard,
  BrutalInput,
  BrutalSelect,
  DemoBanner,
  MobileShell,
  SectionHeaderBox,
  TopBar,
} from '../components/ui';
import { DEV_USERS } from '../components/LoginModal';
import { cognito, currentRoles, logout, setDevIdentity, type Role } from '../lib/auth';
import { AUTH_MODE } from '../lib/config';

const HOME: Record<Role, string> = { volunteer: '/volunteer', coordinator: '/coordinator', caretaker: '/caretaker', donor: '/donor' };

export default function Staff() {
  const nav = useNavigate();
  const [roles, setRoles] = useState<Role[] | null>(null);

  useEffect(() => {
    void currentRoles().then(setRoles);
  }, []);

  return (
    <MobileShell hasBottomNav>
      <TopBar mode={roles && roles.length > 0 ? 'staff' : 'citizen'} roleLabel={roles?.[0]?.toUpperCase()} />
      <DemoBanner showRoleSwitcher onRoleChange={() => void currentRoles().then(setRoles)} />

      <main style={{ padding: '12px 16px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {roles && roles.length > 0 ? (
          <>
            <SectionHeaderBox>Signed In</SectionHeaderBox>
            <BrutalCard style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {roles.map((r) => (
                <Link key={r} className="nb-btn nb-btn--primary nb-btn--full" to={HOME[r]}>
                  Open {r} view
                </Link>
              ))}
              <BrutalButton
                variant="secondary"
                fullWidth
                onClick={async () => {
                  await logout();
                  setRoles([]);
                }}
              >
                Sign out
              </BrutalButton>
            </BrutalCard>
          </>
        ) : AUTH_MODE === 'dev' ? (
          <>
            <SectionHeaderBox>Staff Sign In (Dev)</SectionHeaderBox>
            <BrutalCard style={{ background: '#F6E6C2', padding: '10px 12px' }}>
              <p style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>
                Local demo only: pick a fake identity. The deployed app uses AWS Cognito SRP.
              </p>
            </BrutalCard>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {DEV_USERS.map((u) => (
                <BrutalButton
                  key={u.user}
                  variant="secondary"
                  fullWidth
                  style={{ justifyContent: 'flex-start', textAlign: 'left', fontSize: 13.5 }}
                  onClick={() => {
                    setDevIdentity(u);
                    nav(HOME[u.role]);
                  }}
                >
                  {u.label}
                </BrutalButton>
              ))}
            </div>
            <Link to="/" className="nb-btn nb-btn--pine nb-btn--full">
              Back to Home
            </Link>
          </>
        ) : (
          <CognitoLogin onDone={() => void currentRoles().then(setRoles)} />
        )}
      </main>

      <BottomNav mode="citizen" activeId="home" />
    </MobileShell>
  );
}

function CognitoLogin({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'in' | 'up' | 'confirm'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [signupRole, setSignupRole] = useState<'volunteer' | 'donor'>('volunteer');
  const [error, setError] = useState('');

  async function go(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      if (mode === 'in') {
        await cognito.signIn({ username: email, password });
        onDone();
      } else if (mode === 'up') {
        await cognito.signUp({ username: email, password, options: { userAttributes: { email, given_name: name, 'custom:signupRole': signupRole } } });
        setMode('confirm');
      } else {
        await cognito.confirmSignUp({ username: email, confirmationCode: code });
        setMode('in');
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <SectionHeaderBox>{mode === 'up' ? (signupRole === 'donor' ? 'Food Donor Sign Up' : 'Volunteer Sign Up') : mode === 'confirm' ? 'Confirm Email' : 'Staff Sign In'}</SectionHeaderBox>
      <BrutalCard>
        <form onSubmit={go} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <BrutalInput label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
          {mode !== 'confirm' && (
            <BrutalInput label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete={mode === 'up' ? 'new-password' : 'current-password'} />
          )}
          {mode === 'up' && <BrutalInput label="First name" value={name} onChange={(e) => setName(e.target.value)} required />}
          {mode === 'up' && (
            <BrutalSelect label="I want to" value={signupRole} onChange={(e) => setSignupRole(e.target.value as 'volunteer' | 'donor')}>
              <option value="volunteer">volunteer on runs</option>
              <option value="donor">list surplus food (caterer, restaurant)</option>
            </BrutalSelect>
          )}
          {mode === 'confirm' && <BrutalInput label="Code from email" value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" />}
          {error && <p className="error">{error}</p>}
          <BrutalButton type="submit" variant="primary" fullWidth>
            {mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Confirm'}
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
      </BrutalCard>
    </>
  );
}
