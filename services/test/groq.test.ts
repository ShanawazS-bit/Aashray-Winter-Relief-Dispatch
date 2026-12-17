import { describe, expect, it } from 'vitest';
import { GroqTranscriber } from '../src/adapters/aws/groq.js';
import { MemoryImageStore } from '../src/adapters/memory/local.js';
import { transcriptText } from '../src/lib/voice.js';

const KEY = 'gsk_FAKE_test_key'; // [FAKE] test value only

async function setup(respond: (url: string, init: RequestInit) => Response | Promise<Response>, key = KEY) {
  const images = new MemoryImageStore();
  await images.put('voice/d1.ogg', new Uint8Array([79, 103, 103, 83]), 'audio/ogg');
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(url, init);
  }) as unknown as typeof fetch;
  return { t: new GroqTranscriber(async () => key, images, f), calls };
}

describe('Groq transcriber', () => {
  it('sends the voice note to Groq only, with the key in the header, and returns the text in the shape the flow reads', async () => {
    const { t, calls } = await setup(() => Response.json({ text: 'chaalis packet khana' }));
    const out = await t.transcribe('voice/d1.ogg');
    expect(transcriptText(out)).toBe('chaalis packet khana');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    const form = calls[0]!.init.body as FormData;
    expect(form.get('model')).toBe('whisper-large-v3');
    expect((form.get('file') as File).name).toBe('note.ogg');
    expect(JSON.stringify([...form.keys()])).not.toContain(KEY);
  });

  it('returns nothing, without calling Groq, until a person fills in the key', async () => {
    const { t, calls } = await setup(() => Response.json({ text: 'x' }), '');
    expect(await t.transcribe('voice/d1.ogg')).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('returns nothing on an error status, a bad body or a network failure', async () => {
    expect(await (await setup(() => new Response('rate limited', { status: 429 }))).t.transcribe('voice/d1.ogg')).toBeUndefined();
    expect(await (await setup(() => Response.json({ nope: 1 }))).t.transcribe('voice/d1.ogg')).toBeUndefined();
    expect(await (await setup(() => Promise.reject(new TypeError('fetch failed')))).t.transcribe('voice/d1.ogg')).toBeUndefined();
  });
});
