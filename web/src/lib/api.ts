import { API_URL } from './config';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

export async function api<T = unknown>(method: 'GET' | 'POST', path: string, body?: unknown, opts: { auth?: boolean; headers?: Record<string, string> } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  // Auth (Amplify) loads only for staff calls, so the citizen report page stays small.
  if (opts.auth !== false) Object.assign(headers, await (await import('./auth')).authHeaders());
  const res = await fetch(`${API_URL}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string })?.error ?? `HTTP_${res.status}`);
  return data as T;
}

/** Upload to an S3 presigned POST (or the dev server stand-in). Fields first, file last. */
export async function presignedPost(upload: { url: string; fields: Record<string, string> }, file: Blob) {
  const form = new FormData();
  for (const [k, v] of Object.entries(upload.fields)) form.append(k, v);
  form.append('file', file, 'photo.jpg');
  const res = await fetch(upload.url, { method: 'POST', body: form });
  if (!res.ok) throw new ApiError(res.status, 'UPLOAD_FAILED');
}

/** Human-readable messages for API error codes. */
export const ERRORS: Record<string, string> = {
  TOO_OLD: 'This food was cooked too long ago to be sent out.',
  INVALID_PHONE: 'Enter an Indian mobile number as +91 followed by 10 digits.',
  PHONE_ALREADY_SET: 'A different WhatsApp number is already linked. Ask a coordinator to change it.',
  TEMPERATURE_UNSAFE: 'Hot food must be kept hot and cold food cold. This temperature is unsafe.',
  COOKED_IN_FUTURE: 'Check the cooked time.',
  INVALID_LISTING: 'Please fill in every field.',
  VEHICLE_REQUIRED: 'Bulk vessels need a car or van. A coordinator records your vehicle.',
  NOT_APPROVED: 'A coordinator needs to approve your account before you can see any tickets.',
  NOT_VERIFIED_FOR_NIGHT: 'Night runs (10 PM to 6 AM) need a verified volunteer.',
  SAME_VOLUNTEER: 'You already accepted. A second volunteer must accept before the run starts.',
  ALREADY_ON_A_RUN: 'You are already on a run. Finish or withdraw from it first.',
  NOT_ACCEPTING: 'This ticket is no longer open.',
  STALE: 'This report is too old to dispatch. It has gone to a coordinator.',
  NOT_DISPATCHABLE: 'This report needs a coordinator, not a volunteer run.',
  CONFLICT: 'Someone else changed this ticket at the same moment. Refresh and try again.',
  PHOTO_REQUIRED: 'Take the drop-off photo first.',
  CODE_WRONG: 'That code is not right. Ask the caretaker to check it.',
  CODE_EXPIRED: 'The code has expired. Ask the caretaker for a new one.',
  CODE_LOCKED: 'Too many wrong codes. Ask the caretaker for a new one, or a coordinator to close it.',
  CODE_USED: 'That code was already used.',
  CODE_NOT_ISSUED: 'The caretaker has not generated a code yet.',
  TOO_MANY_CODES: 'Too many codes for this ticket. Ask a coordinator to close it.',
  MANUAL_TRIAGE_REQUIRED: 'Enter headcount and urgency first.',
  NEAR_REQUIRED: 'Allow location to see requests near you.',
  BBOX_REQUIRED: 'Move the map to load tickets.',
  VIEWPORT_TOO_LARGE: 'Zoom in to load tickets for this area.',
  SAFEGUARDING_NOT_DISPATCHABLE: 'Safeguarding cases never go to volunteer dispatch. Use the helplines.',
};
export const errorText = (e: unknown) => (e instanceof ApiError ? (ERRORS[e.code] ?? `Error: ${e.code}`) : 'Network problem. Check your connection and try again.');
