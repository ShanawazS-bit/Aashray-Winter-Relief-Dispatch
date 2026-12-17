import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signIn, signOut, signUp, confirmSignUp } from 'aws-amplify/auth';
import { AUTH_MODE, COGNITO } from './config';

export type Role = 'volunteer' | 'coordinator' | 'caretaker' | 'donor';

export interface DevIdentity {
  user: string;
  role: Role;
  shelter?: string;
}

const DEV_KEY = 'wrd.devIdentity';

if (AUTH_MODE === 'cognito') {
  Amplify.configure({ Auth: { Cognito: { userPoolId: COGNITO.userPoolId, userPoolClientId: COGNITO.userPoolClientId } } });
}

export function getDevIdentity(): DevIdentity | null {
  try {
    return JSON.parse(localStorage.getItem(DEV_KEY) ?? 'null');
  } catch {
    return null;
  }
}

export function setDevIdentity(id: DevIdentity | null) {
  if (id) localStorage.setItem(DEV_KEY, JSON.stringify(id));
  else localStorage.removeItem(DEV_KEY);
}

/** Auth headers for staff requests. Citizens never log in. */
export async function authHeaders(): Promise<Record<string, string>> {
  if (AUTH_MODE === 'dev') {
    const id = getDevIdentity();
    if (!id) return {};
    return { 'x-dev-user': id.user, 'x-dev-role': id.role, ...(id.shelter ? { 'x-dev-shelter': id.shelter } : {}) };
  }
  const s = await fetchAuthSession();
  const token = s.tokens?.idToken?.toString();
  return token ? { authorization: token } : {};
}

export async function currentRoles(): Promise<Role[]> {
  if (AUTH_MODE === 'dev') {
    const id = getDevIdentity();
    return id ? [id.role] : [];
  }
  const s = await fetchAuthSession().catch(() => null);
  const groups = (s?.tokens?.idToken?.payload['cognito:groups'] as string[] | undefined) ?? [];
  return groups.filter((g): g is Role => ['volunteer', 'coordinator', 'caretaker', 'donor'].includes(g));
}

export const cognito = { signIn, signOut, signUp, confirmSignUp };

export async function logout() {
  if (AUTH_MODE === 'dev') setDevIdentity(null);
  else await signOut();
}
