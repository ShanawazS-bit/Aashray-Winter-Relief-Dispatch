import { describe, expect, it } from 'vitest';
import { reporterView, TICKET_STATES } from '../../services/src/lib/states';
import { HI, translate } from '../src/lib/i18n';

describe('Hindi toggle', () => {
  it('every reporter status message the server can send has a Hindi line (keys must match exactly)', () => {
    const now = Date.now();
    for (const s of TICKET_STATES) {
      for (const created of [now, now - 24 * 3600_000]) {
        const { message } = reporterView(s, created, now);
        expect(HI[message], message).toBeTruthy();
      }
    }
  });

  it('falls back to English for a string with no Hindi entry, and English mode is unchanged', () => {
    expect(translate('hi', 'Send report')).toBe('रिपोर्ट भेजें');
    expect(translate('hi', 'not translated yet')).toBe('not translated yet');
    expect(translate('en', 'Send report')).toBe('Send report');
  });

  it('keeps the emergency number as digits in both languages', () => {
    for (const v of Object.values(HI)) expect(v).not.toMatch(/[०-९]/); // Devanagari digits would break tel: recognition by eye
  });
});
