import { randomBytes } from 'node:crypto';
import {
  DISABLED_AI_SUMMARY,
  normalizeAiSummaryConfig,
} from '../../scripts/ai-summary-config.cjs';
import { AiCrypto } from './crypto';

const first = randomBytes(32).toString('base64');
const second = randomBytes(32).toString('base64');
const identityKey = randomBytes(32).toString('base64');
const make = (
  keys: Record<string, string> = { k1: first },
  activeKeyId = 'k1',
  identity = identityKey,
) =>
  new AiCrypto(
    normalizeAiSummaryConfig({
      encryption: { keys, activeKeyId, identityKey: identity },
    }),
  );

describe('AI cryptographic boundaries', () => {
  it('never creates a key implicitly; disabled reads need no crypto', () => {
    const crypto = new AiCrypto(DISABLED_AI_SUMMARY);
    expect(crypto.available).toBe(false);
    expect(() => crypto.seal('secret', 'owner')).toThrow(
      'AI_CRYPTO_UNAVAILABLE',
    );
    expect(() => crypto.decryptPreview('v1.invalid')).toThrow(
      'AI_CRYPTO_UNAVAILABLE',
    );
  });

  it('encrypts with fresh nonces, without plaintext in the persisted envelope', () => {
    const crypto = make();
    const payload = {
      apiKey: 'private-synthetic-key',
      proxy: 'synthetic-password',
    };
    const a = crypto.seal(payload, 'profile:owner-a:generation-1');
    const b = crypto.seal(payload, 'profile:owner-a:generation-1');
    expect(a).not.toEqual(b);
    expect(JSON.stringify(a)).not.toContain(payload.apiKey);
    expect(JSON.stringify(a)).not.toContain(payload.proxy);
    expect(crypto.open(a, 'profile:owner-a:generation-1')).toEqual(payload);
    expect(crypto.open(b, 'profile:owner-a:generation-1')).toEqual(payload);
  });

  it.each([
    'profile:owner-b:generation-1',
    'profile:owner-a:generation-2',
    'job:owner-a:job-1',
  ])('rejects transplant to another AAD %s', (aad) => {
    const crypto = make();
    const envelope = crypto.seal(
      { key: 'synthetic' },
      'profile:owner-a:generation-1',
    );
    expect(() => crypto.open(envelope, aad)).toThrow('AI_CREDENTIAL_INVALID');
  });

  it('rejects tampering, unexpected fields, malformed encoding, key IDs and bounds', () => {
    const crypto = make();
    const envelope = crypto.seal('private', 'owner');
    for (const invalid of [
      { ...envelope, tag: Buffer.alloc(16).toString('base64') },
      { ...envelope, ciphertext: Buffer.from('wrong').toString('base64') },
      { ...envelope, nonce: Buffer.alloc(11).toString('base64') },
      { ...envelope, keyId: 'missing' },
      { ...envelope, keyId: 'constructor' },
      { ...envelope, v: 2 },
      { ...envelope, extra: 'ignored?' },
      { ...envelope, tag: envelope.tag + '\n' },
      { ...envelope, ciphertext: 'A'.repeat(4 * 1024 * 1024 + 4) },
      null,
    ])
      expect(() => crypto.open(invalid, 'owner')).toThrow(
        'AI_CREDENTIAL_INVALID',
      );
  });

  it('supports wrapping-key rotation without changing semantic identity or preview', () => {
    const old = make();
    const rotated = make({ k1: first, k2: second }, 'k2');
    const removed = make({ k2: second }, 'k2');
    const input = {
      actor: 'a',
      command: 'c',
      input: 'digest',
      route: 'receiver',
      exp: 1,
    };
    const sealed = old.seal({ apiKey: 'key' }, 'profile:owner:generation-1');
    const token = old.encryptPreview(input);
    expect(rotated.open(sealed, 'profile:owner:generation-1')).toEqual({
      apiKey: 'key',
    });
    const rewrapped = rotated.seal(
      rotated.open(sealed, 'profile:owner:generation-1'),
      'profile:owner:generation-1',
    );
    expect(removed.open(rewrapped, 'profile:owner:generation-1')).toEqual({
      apiKey: 'key',
    });
    expect(() => removed.open(sealed, 'profile:owner:generation-1')).toThrow(
      'AI_CREDENTIAL_INVALID',
    );
    expect(removed.decryptPreview(token)).toEqual(input);
    expect(old.privateHmac(input)).toBe(removed.privateHmac(input));
  });

  it('separates identities and purposes; canonical object order is stable', () => {
    const crypto = make();
    expect(crypto.privateHmac({ b: { y: 2, x: 1 }, a: 3 })).toBe(
      crypto.privateHmac({ a: 3, b: { x: 1, y: 2 } }),
    );
    expect(crypto.privateHmac({ a: 1 }, 'route')).not.toBe(
      crypto.privateHmac({ a: 1 }, 'lane'),
    );
    const other = make({ k1: first }, 'k1', randomBytes(32).toString('base64'));
    expect(other.privateHmac({ a: 1 })).not.toBe(crypto.privateHmac({ a: 1 }));
    expect(() => other.decryptPreview(crypto.encryptPreview({ a: 1 }))).toThrow(
      'AI_CONFIRMATION_INVALID',
    );
  });

  it('authenticates every preview field and rejects malformed or overlarge tokens', () => {
    const crypto = make();
    const payload = {
      actor: 'a',
      board: 'b',
      command: 'c',
      route: 'r',
      digest: 'd',
    };
    const token = crypto.encryptPreview(payload);
    expect(crypto.decryptPreview(token)).toEqual(payload);
    expect(token).not.toContain('"actor"');
    const [version, nonce, ciphertext, tag] = token.split('.');
    const broken = (ciphertext[0] === 'A' ? 'B' : 'A') + ciphertext.slice(1);
    for (const invalid of [
      `${version}.${nonce}.${broken}.${tag}`,
      token + '.extra',
      token + '\n',
      token.slice(1),
      'v1.',
      'A'.repeat(45001),
      null,
    ])
      expect(() => crypto.decryptPreview(invalid)).toThrow(
        'AI_CONFIRMATION_INVALID',
      );
    expect(() =>
      crypto.encryptPreview({ text: 'a'.repeat(33 * 1024) }),
    ).toThrow('AI_CREDENTIAL_INVALID');
  });
});
