import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { log } from '../../lib/log.js';
import type { ImageStore, Transcriber } from '../../core/ports.js';

/**
 * Donor voice notes through Groq's hosted open Whisper (exception in claude.md, decided 2026-12-17:
 * the AWS organization's SCP blocks Amazon Transcribe in this account). The key lives only in
 * Secrets Manager, typed by a person, and is sent only to api.groq.com.
 */
const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const MODEL = 'whisper-large-v3'; // multilingual; better than turbo on Hindi and code-switching
const KEY_TTL_MS = 5 * 60_000; // a replaced key is picked up within 5 minutes

export function groqApiKey(secretArn: string, sm = new SecretsManagerClient({})): () => Promise<string> {
  let cached: { at: number; value: Promise<string> } | undefined;
  return () => {
    if (!cached || Date.now() - cached.at > KEY_TTL_MS) {
      const value = sm
        .send(new GetSecretValueCommand({ SecretId: secretArn }))
        .then((r) => String((JSON.parse(r.SecretString ?? '{}') as { apiKey?: unknown }).apiKey ?? '').trim());
      value.catch(() => (cached = undefined)); // retry next call instead of caching a failure
      cached = { at: Date.now(), value };
    }
    return cached.value;
  };
}

export class GroqTranscriber implements Transcriber {
  constructor(
    private apiKey: () => Promise<string>,
    private images: ImageStore,
    private fetchFn: typeof fetch = fetch,
  ) {}

  /** Returns a Transcribe-shaped result so the voice flow is unchanged; undefined on any failure. */
  async transcribe(mediaKey: string) {
    const key = await this.apiKey();
    if (!key) {
      log.warn('groq api key not filled in');
      return undefined;
    }
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(await this.images.get(mediaKey))], { type: 'audio/ogg' }), 'note.ogg');
    form.append('model', MODEL);
    form.append('response_format', 'json');
    try {
      const r = await this.fetchFn(GROQ_URL, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) {
        log.warn('groq transcription failed', { status: r.status }); // never log the body or the audio
        return undefined;
      }
      const text = ((await r.json()) as { text?: unknown }).text;
      return typeof text === 'string' ? { results: { transcripts: [{ transcript: text }] } } : undefined;
    } catch (e) {
      log.warn('groq transcription error', { name: (e as Error).name });
      return undefined;
    }
  }
}
