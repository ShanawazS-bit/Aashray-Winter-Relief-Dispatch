/** Build-time config. Region and IDs come from the CDK outputs (see README). */
export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? 'http://localhost:8787';
export const AUTH_MODE: 'dev' | 'cognito' = import.meta.env.VITE_AUTH_MODE === 'cognito' ? 'cognito' : 'dev';
export const COGNITO = {
  userPoolId: (import.meta.env.VITE_USER_POOL_ID as string) ?? '',
  userPoolClientId: (import.meta.env.VITE_USER_POOL_CLIENT_ID as string) ?? '',
};
export const EMERGENCY = '112';
export const CHILDLINE = '1098';
