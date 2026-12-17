import { describe, expect, it } from 'vitest';
import { heardText, transcriptText, validateVoiceExtraction } from '../src/lib/voice.js';

describe('voice note listing rules', () => {
  it('reads the transcript text', () => {
    expect(transcriptText({ results: { transcripts: [{ transcript: ' 40   packs ' }] } })).toBe('40 packs');
    expect(transcriptText({})).toBe('');
  });

  it('rejects unclear output and leaves an unknown pickup for a location pin', () => {
    const ok = '{"portions":40,"packaging":"INDIVIDUAL_PACKS","pickupChoice":0}';
    const r = validateVoiceExtraction(ok, 1);
    expect(r).toEqual({ ok: true, value: { packaging: 'INDIVIDUAL_PACKS', portions: 40, pickupIndex: 0 } });
    expect(validateVoiceExtraction(ok.replace('"pickupChoice":0', '"pickupChoice":1'), 1)).toEqual({ ok: true, value: { packaging: 'INDIVIDUAL_PACKS', portions: 40 } });
    expect(validateVoiceExtraction(ok.replace('40', 'null'), 1)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    // Cooked time and temperature are no longer asked for: the old keys are unexpected output.
    expect(validateVoiceExtraction(ok.replace('}', ',"temperatureC":65}'), 1)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    expect(validateVoiceExtraction('not json', 1)).toEqual({ ok: false, reason: 'VOICE_UNCLEAR' });
    if (r.ok) expect(heardText(r.value, 'Ratu Road kitchen')).toBe('We heard: 40 packed meals, pickup "Ratu Road kitchen". Wrong? Send a new voice note.');
  });
});

