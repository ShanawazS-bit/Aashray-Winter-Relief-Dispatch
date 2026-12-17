import { describe, expect, it } from 'vitest';
import { heardText, istClock, nextIstClock, transcriptText, validateVoiceExtraction } from '../src/lib/voice.js';

const ist = (h: number, m = 0) => Date.UTC(2026, 11, 17, h, m) - 5.5 * 3600_000;
const NOW = ist(18); // 18:00 IST

describe('voice note listing rules', () => {
  it('reads the transcript text', () => {
    expect(transcriptText({ results: { transcripts: [{ transcript: ' 40   packs ' }] } })).toBe('40 packs');
    expect(transcriptText({})).toBe('');
  });

  it('rejects unclear output and leaves an unknown pickup for a location pin', () => {
    const ok = '{"portions":40,"packaging":"INDIVIDUAL_PACKS","pickupChoice":0}';
    const r = validateVoiceExtraction(ok, 1, NOW);
    expect(r).toEqual({ ok: true, value: { packaging: 'INDIVIDUAL_PACKS', portions: 40, pickupIndex: 0 } });
    expect(validateVoiceExtraction(ok.replace('"pickupChoice":0', '"pickupChoice":1'), 1, NOW)).toEqual({ ok: true, value: { packaging: 'INDIVIDUAL_PACKS', portions: 40 } });
    expect(validateVoiceExtraction(ok.replace('40', 'null'), 1, NOW)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    // Cooked time and temperature are no longer asked for: the old keys are unexpected output.
    expect(validateVoiceExtraction(ok.replace('}', ',"temperatureC":65}'), 1, NOW)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    expect(validateVoiceExtraction('not json', 1, NOW)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    if (r.ok) expect(heardText(r.value, 'Ratu Road kitchen')).toBe('We heard: 40 packed meals, pickup "Ratu Road kitchen". Wrong? Send a new voice note.');
  });

  it('reads "ready later" as the next such time in India, inside the booking bounds, and never guesses a time', () => {
    const v = (readyTime: unknown) => validateVoiceExtraction(JSON.stringify({ portions: 40, packaging: 'INDIVIDUAL_PACKS', pickupChoice: 0, readyTime }), 1, NOW);
    expect(v('22:00')).toMatchObject({ ok: true, value: { readyAt: ist(22) } });
    expect(v('06:30')).toMatchObject({ ok: true, value: { readyAt: ist(30, 30) } }); // tomorrow morning
    expect(v('18:10')).toEqual({ ok: true, value: { packaging: 'INDIVIDUAL_PACKS', portions: 40, pickupIndex: 0 } }); // under 15 min: ready now
    expect(v(null)).toMatchObject({ ok: true });
    expect((v(null) as { value: object }).value).not.toHaveProperty('readyAt');
    for (const bad of ['10 pm', '25:00', '7:5', 'tonight', '']) expect(v(bad)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    expect(nextIstClock(18, 0, NOW)).toBe(ist(42)); // the same minute is tomorrow
    expect(istClock(ist(22))).toBe('22:00');
    const r = v('22:00');
    if (r.ok) expect(heardText(r.value, 'Hall')).toBe('We heard: 40 packed meals, pickup "Hall", ready at 22:00. Wrong? Send a new voice note.');
  });
});
