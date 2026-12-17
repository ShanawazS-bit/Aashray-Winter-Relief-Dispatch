import { describe, expect, it } from 'vitest';
import { isFreshCapture, randomToken } from '../src/lib/image';

describe('isFreshCapture', () => {
  const file = (lastModified: number) => new File(['x'], 'p.jpg', { lastModified });

  it('accepts photos taken in the last 5 minutes and rejects older gallery photos', () => {
    const now = 1_000_000_000;
    expect(isFreshCapture(file(now - 60_000), now)).toBe(true);
    expect(isFreshCapture(file(now - 5 * 60_000 + 1), now)).toBe(true);
    expect(isFreshCapture(file(now - 5 * 60_000), now)).toBe(false);
    expect(isFreshCapture(file(now - 24 * 3600_000), now)).toBe(false);
  });
});

describe('randomToken', () => {
  it('is 256 bits of URL-safe base64 with no padding', () => {
    const t = randomToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('does not repeat', () => {
    expect(new Set(Array.from({ length: 200 }, randomToken)).size).toBe(200);
  });
});
