import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import type { AiSummaryConfig } from '../../scripts/ai-summary-config.cjs';

export type SecretEnvelope = {
  v: 1;
  keyId: string;
  nonce: string;
  ciphertext: string;
  tag: string;
};

const MAX_PLAINTEXT = 3 * 1024 * 1024;
const MAX_PREVIEW = 32 * 1024;

/** Private canonical metadata; never return these values or hashes to clients. */
function canonical(value: unknown, depth = 0): unknown {
  if (depth > 32) throw new Error('AI_CREDENTIAL_INVALID');
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value))
    return value.map((item) => canonical(item, depth + 1));
  if (value && typeof value === 'object') {
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    )
      throw new Error('AI_CREDENTIAL_INVALID');
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item, depth + 1)]),
    );
  }
  throw new Error('AI_CREDENTIAL_INVALID');
}
function encode(value: unknown, limit: number): Buffer {
  const data = Buffer.from(JSON.stringify(canonical(value)), 'utf8');
  if (!data.length || data.length > limit)
    throw new Error('AI_CREDENTIAL_INVALID');
  return data;
}
function bytes(value: unknown, length?: number): Buffer {
  if (
    typeof value !== 'string' ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value,
    )
  )
    throw new Error('AI_CREDENTIAL_INVALID');
  const result = Buffer.from(value, 'base64');
  if (
    result.toString('base64') !== value ||
    (length !== undefined && result.length !== length)
  )
    throw new Error('AI_CREDENTIAL_INVALID');
  return result;
}
function aadBytes(aad: string): Buffer {
  if (typeof aad !== 'string' || !aad || Buffer.byteLength(aad) > 2048)
    throw new Error('AI_CREDENTIAL_INVALID');
  return Buffer.from(`ohmyretro-ai-envelope-v1\0${aad}`, 'utf8');
}

/** No network, persistence or implicit key generation. All writes require caller ACLs. */
export class AiCrypto {
  readonly available: boolean;

  constructor(private readonly config: AiSummaryConfig) {
    this.available = config.encryption !== null;
  }

  private encryption() {
    if (!this.config.encryption) throw new Error('AI_CRYPTO_UNAVAILABLE');
    return this.config.encryption;
  }

  private derive(purpose: string): Buffer {
    if (!/^[A-Za-z0-9:_-]{1,64}$/.test(purpose))
      throw new Error('AI_CREDENTIAL_INVALID');
    return Buffer.from(
      hkdfSync(
        'sha256',
        bytes(this.encryption().identityKey, 32),
        Buffer.from('ohmyretro-ai-v1'),
        Buffer.from(purpose),
        32,
      ),
    );
  }

  seal(payload: unknown, aad: string): SecretEnvelope {
    const encryption = this.encryption();
    const key = bytes(encryption.keys[encryption.activeKeyId], 32);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aadBytes(aad));
    const ciphertext = Buffer.concat([
      cipher.update(encode(payload, MAX_PLAINTEXT)),
      cipher.final(),
    ]);
    return {
      v: 1,
      keyId: encryption.activeKeyId,
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
    };
  }

  open<T = unknown>(input: unknown, aad: string): T {
    const encryption = this.encryption();
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error();
      const envelope = input as SecretEnvelope;
      const names = Object.keys(envelope).sort().join(',');
      if (
        names !== 'ciphertext,keyId,nonce,tag,v' ||
        envelope.v !== 1 ||
        typeof envelope.keyId !== 'string' ||
        !Object.hasOwn(encryption.keys, envelope.keyId) ||
        typeof envelope.ciphertext !== 'string' ||
        envelope.ciphertext.length > 4 * Math.ceil(MAX_PLAINTEXT / 3)
      )
        throw new Error();
      const decipher = createDecipheriv(
        'aes-256-gcm',
        bytes(encryption.keys[envelope.keyId], 32),
        bytes(envelope.nonce, 12),
      );
      decipher.setAAD(aadBytes(aad));
      decipher.setAuthTag(bytes(envelope.tag, 16));
      const plaintext = Buffer.concat([
        decipher.update(bytes(envelope.ciphertext)),
        decipher.final(),
      ]);
      if (plaintext.length > MAX_PLAINTEXT) throw new Error();
      return JSON.parse(plaintext.toString('utf8')) as T;
    } catch {
      throw new Error('AI_CREDENTIAL_INVALID');
    }
  }

  encryptPreview(payload: unknown): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.derive('preview'), nonce);
    cipher.setAAD(Buffer.from('ohmyretro-ai-preview-v1'));
    const ciphertext = Buffer.concat([
      cipher.update(encode(payload, MAX_PREVIEW)),
      cipher.final(),
    ]);
    return [
      'v1',
      nonce.toString('base64url'),
      ciphertext.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
    ].join('.');
  }

  decryptPreview<T = unknown>(token: unknown): T {
    const key = this.derive('preview');
    try {
      if (typeof token !== 'string' || token.length > 45000) throw new Error();
      const [version, nonce, ciphertext, tag, extra] = token.split('.');
      if (
        version !== 'v1' ||
        extra !== undefined ||
        !nonce ||
        !ciphertext ||
        !tag
      )
        throw new Error();
      const fields = [nonce, ciphertext, tag].map((value) => {
        if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
        const decoded = Buffer.from(value, 'base64url');
        if (decoded.toString('base64url') !== value) throw new Error();
        return decoded;
      });
      if (
        fields[0].length !== 12 ||
        fields[2].length !== 16 ||
        fields[1].length > MAX_PREVIEW
      )
        throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', key, fields[0]);
      decipher.setAAD(Buffer.from('ohmyretro-ai-preview-v1'));
      decipher.setAuthTag(fields[2]);
      return JSON.parse(
        Buffer.concat([decipher.update(fields[1]), decipher.final()]).toString(
          'utf8',
        ),
      ) as T;
    } catch {
      throw new Error('AI_CONFIRMATION_INVALID');
    }
  }

  privateHmac(value: unknown, purpose = 'route'): string {
    return createHmac('sha256', this.derive(`hmac:${purpose}`))
      .update(encode(value, MAX_PLAINTEXT))
      .digest('hex');
  }
}
