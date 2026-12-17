import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { cognito, currentRoles, logout, setDevIdentity, type DevIdentity, type Role } from '../lib/auth';
import { AUTH_MODE } from '../lib/config';

const HOME: Record<Role, string> = { volunteer: '/volunteer', coordinator: '/coordinator', caretaker: '/caretaker', donor: '/donor' };

/** DEV MODE identities: all fake seed data. */
const DEV_USERS: (DevIdentity & { label: string })[] = [
  { label: '[FAKE] Asha (verified volunteer)', user: 'vol-fake-asha', role: 'volunteer' },
  { label: '[FAKE] Ravi (verified volunteer)', user: 'vol-fake-ravi', role: 'volunteer' },
  { label: '[FAKE] NGO Partner Van (verified vehicle)', user: 'vol-fake-van', role: 'volunteer' },
  { label: '[FAKE] New signup (not approved)', user: 'vol-fake-new', role: 'volunteer' },
  { label: '[FAKE] Coordinator', user: 'coord-fake-1', role: 'coordinator' },
  { label: '[FAKE] Caretaker, Kashmere Gate', user: 'care-fake-1', role: 'caretaker', shelter: 'shelter-fake-01' },
  { label: '[FAKE] Caretaker, Sarai Kale Khan', user: 'care-fake-2', role: 'caretaker', shelter: 'shelter-fake-02' },
  { label: '[FAKE] Caretaker, Jama Masjid', user: 'care-fake-3', role: 'caretaker', shelter: 'shelter-fake-03' },
  { label: '[FAKE] Caretaker, Nizamuddin hunger spot', user: 'care-fake-4', role: 'caretaker', shelter: 'hunger-fake-01' },
  { label: '[FAKE] Caterer (food donor)', user: 'donor-fake-1', role: 'donor' },
];

export default function Staff() {
  const nav = useNavigate();
  const [roles, setRoles] = useState<Role[] | null>(null);

  useEffect(() => {
    void currentRoles().then(setRoles);
  }, []);

  if (roles && roles.length > 0) {
    return (
      <main className="page">
        <h1>Signed in</h1>
        <ul className="plain">
          {roles.map((r) => (
            <li key={r}>
              <Link className="button primary" to={HOME[r]}>Open {r} view</Link>
            </li>
          ))}
        </ul>
        <button className="secondary" onClick={async () => { await logout(); setRoles([]); }}>Sign out</button>
      </main>
    );
  }

  if (AUTH_MODE === 'dev') {
    return (
      <main className="page">
        <h1>Staff sign in (dev mode)</h1>
        <p className="warn">Local demo only: pick a fake identity. The deployed app uses Cognito.</p>
        <ul className="plain">
          {DEV_USERS.map((u) => (
            <li key={u.user}>
              <button className="secondary wide" onClick={() => { setDevIdentity(u); nav(HOME[u.role]); }}>{u.label}</button>
            </li>
          ))}
        </ul>
        <Link to="/">Back to report</Link>
      </main>
    );
  }
  return <CognitoLogin onDone={() => void currentRoles().then(setRoles)} />;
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
    <main className="page">
      <h1>{mode === 'up' ? (signupRole === 'donor' ? 'Food donor sign up' : 'Volunteer sign up') : mode === 'confirm' ? 'Confirm email' : 'Staff sign in'}</h1>
      <form className="card" onSubmit={go}>
        <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" /></label>
        {mode !== 'confirm' && <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete={mode === 'up' ? 'new-password' : 'current-password'} /></label>}
        {mode === 'up' && <label>First name<input value={name} onChange={(e) => setName(e.target.value)} required /></label>}
        {mode === 'up' && (
          <label>
            I want to
            <select value={signupRole} onChange={(e) => setSignupRole(e.target.value as 'volunteer' | 'donor')}>
              <option value="volunteer">volunteer on runs</option>
              <option value="donor">list surplus food (caterer, restaurant)</option>
            </select>
          </label>
        )}
        {mode === 'confirm' && <label>Code from email<input value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" /></label>}
        {error && <p className="error">{error}</p>}
        <button className="primary wide">{mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Confirm'}</button>
      </form>
      {mode === 'in' ? (
        <p>New volunteer or food donor? <button className="link" onClick={() => setMode('up')}>Sign up</button>. A coordinator approves you first.</p>
      ) : (
        <button className="link" onClick={() => setMode('in')}>Back to sign in</button>
      )}
    </main>
  );
}
