import { describe, expect, it } from 'vitest';
import { cookedAtFromClock, heardText, transcriptText, validateVoiceExtraction } from '../src/lib/voice.js';

const NOW = Date.UTC(2026, 11, 17, 15, 0); // 20:30 IST

describe('voice note listing rules', () => {
  it('reads the transcript text', () => {
    expect(transcriptText({ results: { transcripts: [{ transcript: ' 40   packs ' }] } })).toBe('40 packs');
    expect(transcriptText({})).toBe('');
  });

  it('puts a clock time on the latest IST day not in the future', () => {
    expect(cookedAtFromClock('19:30', NOW)).toBe(NOW - 60 * 60_000);
    expect(cookedAtFromClock('23:00', NOW)).toBe(NOW - 21.5 * 3_600_000);
    expect(cookedAtFromClock('25:00', NOW)).toBeUndefined();
  });

  it('rejects unclear output and leaves an unknown pickup for a location pin', () => {
    const ok = '{"portions":40,"packaging":"INDIVIDUAL_PACKS","cookedTime":"19:30","temperatureC":null,"pickupChoice":0}';
    const r = validateVoiceExtraction(ok, 1, NOW);
    expect(r).toEqual({ ok: true, value: { packaging: 'INDIVIDUAL_PACKS', portions: 40, cookedAt: NOW - 3_600_000, pickupIndex: 0 } });
    expect(validateVoiceExtraction(ok.replace('"pickupChoice":0', '"pickupChoice":1'), 1, NOW)).toEqual({ ok: true, value: { packaging: 'INDIVIDUAL_PACKS', portions: 40, cookedAt: NOW - 3_600_000 } });
    expect(validateVoiceExtraction(ok.replace('40', 'null'), 1, NOW)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    expect(validateVoiceExtraction('{"portions":40,"extra":1}', 1, NOW)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    expect(validateVoiceExtraction('not json', 1, NOW)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    if (r.ok) expect(heardText(r.value, 'Karol Bagh kitchen')).toContain('cooked 19:30');
  });
});
