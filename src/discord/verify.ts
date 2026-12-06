/**
 * Discord signs every interaction with Ed25519. Verify before trusting anything in the body.
 * https://discord.com/developers/docs/interactions/overview#setting-up-an-endpoint-validating-security-request-headers
 */
export async function verifyDiscordRequest(request: Request, publicKeyHex: string | undefined): Promise<string | null> {
  const signature = hexToBytes(request.headers.get('X-Signature-Ed25519') ?? '', 64);
  const timestamp = request.headers.get('X-Signature-Timestamp');
  // A missing secret (e.g. a fresh deploy before `wrangler secret put`) rejects every request.
  const publicKey = hexToBytes(publicKeyHex ?? '', 32);
  if (!signature || !timestamp || !publicKey) return null;

  const body = await request.text();
  try {
    const key = await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']);
    const valid = await crypto.subtle.verify('Ed25519', key, signature, new TextEncoder().encode(timestamp + body));
    return valid ? body : null;
  } catch {
    return null;
  }
}

function hexToBytes(hex: string, expectedLength: number): Uint8Array<ArrayBuffer> | null {
  if (hex.length !== expectedLength * 2 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const bytes = new Uint8Array(expectedLength);
  for (let i = 0; i < expectedLength; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
