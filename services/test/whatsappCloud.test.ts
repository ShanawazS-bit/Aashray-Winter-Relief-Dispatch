import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MemoryImageStore } from '../src/adapters/memory/local.js';
import { CloudApiMessenger, type CloudApiSecret } from '../src/adapters/aws/whatsappCloud.js';
import { handleWebhook } from '../src/handlers/whatsappWebhook.js';
import { cloudApiToEvents, parseWhatsAppEvent, verifyMetaSignature } from '../src/lib/whatsapp.js';

// [FAKE] test values only.
const S: CloudApiSecret = { accessToken: 'fake-token', appSecret: 'fake-app-secret', verifyToken: 'fake-verify-token-0123456789' };
const PHONE_ID = '1620771004442749';
process.env.META_PHONE_NUMBER_ID = PHONE_ID;
const sign = (body: string, secret = S.appSecret) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
const webhookBody = (phoneId = PHONE_ID) =>
  JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-fake',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: phoneId },
              messages: [{ from: '919811100001', id: 'wamid.fake1', timestamp: '1', type: 'text', text: { body: 'hi' } }],
            },
          },
        ],
      },
    ],
  });

describe('Meta Cloud API webhook', () => {
  it('checks the signature on the exact bytes, in constant time', () => {
    const body = webhookBody();
    expect(verifyMetaSignature(Buffer.from(body), sign(body), S.appSecret)).toBe(true);
    expect(verifyMetaSignature(Buffer.from(body + ' '), sign(body), S.appSecret)).toBe(false);
    expect(verifyMetaSignature(Buffer.from(body), sign(body, 'other'), S.appSecret)).toBe(false);
    expect(verifyMetaSignature(Buffer.from(body), undefined, S.appSecret)).toBe(false);
    expect(verifyMetaSignature(Buffer.from(body), 'sha256=zz', S.appSecret)).toBe(false);
    expect(verifyMetaSignature(Buffer.from(body), sign(body, ''), '')).toBe(false);
  });

  it('re-wraps messages for our number into the shape the WhatsApp Lambda parses', () => {
    const events = cloudApiToEvents(JSON.parse(webhookBody()), PHONE_ID);
    expect(events).toHaveLength(1);
    expect(parseWhatsAppEvent(events[0]!)).toEqual([expect.objectContaining({ kind: 'text', text: 'hi', id: 'wamid.fake1', from: '+919811100001' })]);
    expect(cloudApiToEvents(JSON.parse(webhookBody('999')), PHONE_ID)).toEqual([]);
    expect(cloudApiToEvents({ object: 'page', entry: [] }, PHONE_ID)).toEqual([]);
  });

  it('answers the subscription check only with the right verify token', async () => {
    const get = (q: Record<string, string>) => handleWebhook({ httpMethod: 'GET', headers: {}, body: null, isBase64Encoded: false, queryStringParameters: q }, { secret: async () => S, publish: async () => {} });
    expect(await get({ 'hub.mode': 'subscribe', 'hub.verify_token': S.verifyToken, 'hub.challenge': '12345' })).toMatchObject({ statusCode: 200, body: '12345' });
    expect((await get({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '12345' })).statusCode).toBe(403);
    expect((await get({ 'hub.mode': 'subscribe', 'hub.verify_token': S.verifyToken, 'hub.challenge': '<script>' })).statusCode).toBe(403);
  });

  it('passes the subscription check before the token and app secret are filled in, but accepts no messages', async () => {
    const empty = { ...S, accessToken: '', appSecret: '' };
    const published: string[] = [];
    const deps = { secret: async () => empty, publish: async (m: string) => void published.push(m) };
    const q = { 'hub.mode': 'subscribe', 'hub.verify_token': S.verifyToken, 'hub.challenge': '42' };
    expect(await handleWebhook({ httpMethod: 'GET', headers: {}, body: null, isBase64Encoded: false, queryStringParameters: q }, deps)).toMatchObject({ statusCode: 200, body: '42' });
    const body = webhookBody();
    const r = await handleWebhook({ httpMethod: 'POST', headers: { 'x-hub-signature-256': sign(body, '') }, body, isBase64Encoded: false, queryStringParameters: null }, deps);
    expect(r.statusCode).toBe(401);
    expect(published).toEqual([]);
    await expect(new CloudApiMessenger(PHONE_ID, async () => empty, new MemoryImageStore()).send('+919811100001', 'x')).rejects.toThrow('not filled in');
  });

  it('publishes signed messages and drops unsigned ones without reading them', async () => {
    const published: string[] = [];
    const post = (body: string, headers: Record<string, string>) =>
      handleWebhook({ httpMethod: 'POST', headers, body, isBase64Encoded: false, queryStringParameters: null }, { secret: async () => S, publish: async (m) => void published.push(m) });
    const body = webhookBody();
    expect((await post(body, {})).statusCode).toBe(401);
    expect((await post(body, { 'X-Hub-Signature-256': sign(body, 'forged') })).statusCode).toBe(401);
    expect(published).toEqual([]);
    expect((await post(body, { 'x-hub-signature-256': sign(body) })).statusCode).toBe(200);
    expect(published).toHaveLength(1);
  });
});

describe('Cloud API messenger', () => {
  const fakeFetch = (mediaUrl: string, size = 3) => {
    const calls: { url: string; auth?: string; body?: string }[] = [];
    const f = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, auth: (init?.headers as Record<string, string>)?.authorization, body: init?.body as string });
      if (url.includes('/messages')) return new Response('{}');
      if (url.startsWith('https://graph.facebook.com/')) return Response.json({ url: mediaUrl, mime_type: 'image/jpeg', file_size: size });
      return new Response(new Uint8Array([1, 2, 3]));
    }) as typeof fetch;
    return { f, calls };
  };

  it('sends text to the number without the plus, with the token only in the header', async () => {
    const { f, calls } = fakeFetch('https://lookaside.fbsbx.com/x');
    await new CloudApiMessenger(PHONE_ID, async () => S, new MemoryImageStore(), 'v26.0', f).send('+919811100001', 'hello');
    expect(calls[0]!.url).toBe(`https://graph.facebook.com/v26.0/${PHONE_ID}/messages`);
    expect(calls[0]!.auth).toBe('Bearer fake-token');
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ messaging_product: 'whatsapp', to: '919811100001', text: { body: 'hello' } });
  });

  it('copies media into our bucket, and never sends the token to a host outside Meta', async () => {
    const images = new MemoryImageStore();
    const ok = fakeFetch('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1');
    expect(await new CloudApiMessenger(PHONE_ID, async () => S, images, 'v26.0', ok.f).saveMedia('m1', 'raw/x.jpg')).toBe('image/jpeg');
    expect(await images.exists('raw/x.jpg')).toBe(true);

    for (const bad of ['https://evil.example/x', 'http://lookaside.fbsbx.com/x', 'https://fbsbx.com.evil.example/x']) {
      const b = fakeFetch(bad);
      await expect(new CloudApiMessenger(PHONE_ID, async () => S, images, 'v26.0', b.f).saveMedia('m1', 'raw/y.jpg')).rejects.toThrow('unexpected media host');
      expect(b.calls).toHaveLength(1);
    }
    const big = fakeFetch('https://lookaside.fbsbx.com/x', 17 * 1024 * 1024);
    await expect(new CloudApiMessenger(PHONE_ID, async () => S, images, 'v26.0', big.f).saveMedia('m1', 'raw/z.jpg')).rejects.toThrow('too large');
  });

  it('reports only Meta\'s error code on a failed send, never the message that can echo the number', async () => {
    const err = { error: { message: 'Recipient +919811100001 not in allowed list', type: 'OAuthException', code: 131030, error_subcode: 2494010 } };
    const f = (async () => new Response(JSON.stringify(err), { status: 400 })) as typeof fetch;
    const p = new CloudApiMessenger(PHONE_ID, async () => S, new MemoryImageStore(), 'v26.0', f).send('+919811100001', 'x');
    await expect(p).rejects.toThrow('Graph API 400 code=131030 subcode=2494010 type=OAuthException');
    await expect(p).rejects.not.toThrow(/9811100001|allowed/);
    const junk = (async () => new Response('<html>', { status: 500 })) as typeof fetch;
    await expect(new CloudApiMessenger(PHONE_ID, async () => S, new MemoryImageStore(), 'v26.0', junk).send('+919811100001', 'x')).rejects.toThrow('Graph API 500 code=- subcode=- type=-');
  });
});
