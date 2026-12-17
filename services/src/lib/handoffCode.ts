import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Shelter handoff codes: server-generated, single-use, expiring, stored hashed,
 * with limited attempts. The plaintext is returned exactly once (to the caretaker).
 */
export const CODE_TTL_MS = 2 * 60 * 60_000;
export const MAX_ATTEMPTS = 5;

export interface StoredCode {
  hash: string;
  expiresAt: number;
  attempts: number;
  used: boolean;
}

export function generateCode(digits: number): string {
  if (!Number.isInteger(digits) || digits < 4 || digits > 8) throw new Error('digits must be 4..8');
  return String(randomInt(0, 10 ** digits)).padStart(digits, '0');
}

export function hashCode(pepper: string, ticketId: string, code: string): string {
  return createHmac('sha256', pepper).update(`${ticketId}:${code}`).digest('hex');
}

export function newStoredCode(pepper: string, ticketId: string, code: string, nowMs: number): StoredCode {
  return { hash: hashCode(pepper, ticketId, code), expiresAt: nowMs + CODE_TTL_MS, attempts: 0, used: false };
}

export type VerifyResult = 'ok' | 'wrong' | 'expired' | 'used' | 'locked' | 'missing';

/** Check WITHOUT mutating. The caller must persist attempts+1 (conditionally) before trusting 'ok'. */
export function checkCode(
  stored: StoredCode | undefined,
  pepper: string,
  ticketId: string,
  candidate: string,
  nowMs: number,
): VerifyResult {
  if (!stored) return 'missing';
  if (stored.used) return 'used';
  if (stored.attempts >= MAX_ATTEMPTS) return 'locked';
  if (nowMs > stored.expiresAt) return 'expired';
  if (!/^\d{4,8}$/.test(candidate)) return 'wrong';
  const a = Buffer.from(stored.hash, 'hex');
  const b = Buffer.from(hashCode(pepper, ticketId, candidate), 'hex');
  return a.length === b.length && timingSafeEqual(a, b) ? 'ok' : 'wrong';
}

export function pseudonymize(pepper: string, actorId: string): string {
  return createHmac('sha256', pepper).update(`actor:${actorId}`).digest('hex').slice(0, 16);
}

export function hashToken(token: string): string {
  return createHmac('sha256', 'status-token').update(token).digest('hex');
}
