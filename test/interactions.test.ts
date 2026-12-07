import { createExecutionContext, env } from 'cloudflare:test';
import { InteractionResponseType, InteractionType, MessageFlags } from 'discord-api-types/v10';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from '../src/index.js';

let privateKey: CryptoKey;
let testEnv: Env;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  privateKey = pair.privateKey;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  testEnv = { ...env, DISCORD_PUBLIC_KEY: [...raw].map((b) => b.toString(16).padStart(2, '0')).join('') };
});

async function signedRequest(body: unknown, { tamper = false } = {}): Promise<Request> {
  const text = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const sig = new Uint8Array(
    await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(timestamp + text)),
  );
  if (tamper) sig[0]! ^= 1;
  return new Request('https://example.com/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Signature-Ed25519': [...sig].map((b) => b.toString(16).padStart(2, '0')).join(''),
      'X-Signature-Timestamp': timestamp,
    },
    body: text,
  });
}

function rollInteraction(dice?: string) {
  return {
    type: InteractionType.ApplicationCommand,
    id: '1',
    application_id: '2',
    token: 't',
    version: 1,
    member: { nick: 'Bambino', user: { id: '3', username: 'bambino', global_name: null } },
    data: {
      type: 1,
      id: '4',
      name: 'roll',
      options: dice === undefined ? [] : [{ type: 3, name: 'dice', value: dice }],
    },
  };
}

const call = (request: Request) =>
  worker.fetch(request as Parameters<typeof worker.fetch>[0], testEnv, createExecutionContext());

describe('interactions endpoint', () => {
  it('answers PING with PONG', async () => {
    const res = await call(await signedRequest({ type: InteractionType.Ping }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: InteractionResponseType.Pong });
  });

  it('rejects a bad signature', async () => {
    const res = await call(await signedRequest({ type: InteractionType.Ping }, { tamper: true }));
    expect(res.status).toBe(401);
  });

  it('rejects a request with no signature headers', async () => {
    const res = await call(new Request('https://example.com/interactions', { method: 'POST', body: '{"type":1}' }));
    expect(res.status).toBe(401);
  });

  it('rejects everything, without crashing, when the public key secret is missing', async () => {
    const noKey = { ...testEnv, DISCORD_PUBLIC_KEY: undefined } as unknown as Env;
    const res = await worker.fetch(
      (await signedRequest({ type: InteractionType.Ping })) as Parameters<typeof worker.fetch>[0],
      noKey,
      createExecutionContext(),
    );
    expect(res.status).toBe(401);
  });

  it('404s other paths and serves a health check', async () => {
    expect((await call(new Request('https://example.com/nope'))).status).toBe(404);
    expect((await call(new Request('https://example.com/'))).status).toBe(200);
  });

  it('runs /roll with the default 2d6', async () => {
    const res = await call(await signedRequest(rollInteraction()));
    const json = (await res.json()) as any;
    expect(json.type).toBe(InteractionResponseType.ChannelMessageWithSource);
    const embed = json.data.embeds[0];
    expect(embed.author.name).toBe('Bambino');
    expect(embed.title).toBe('🎲 2d6');
    expect(embed.description).toMatch(/^2d6 \(\d, \d\) = \*\*\d+\*\*\n\*\*(10\+|7–9|6−) · /);
  });

  it('replies privately to an invalid /roll', async () => {
    const res = await call(await signedRequest(rollInteraction('2d6 banana')));
    const json = (await res.json()) as any;
    expect(json.data.flags).toBe(MessageFlags.Ephemeral);
    expect(json.data.content).toMatch(/\+ or -/);
  });
});
