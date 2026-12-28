import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

// Field-level AES-256-GCM encryption for secrets stored at rest alongside ordinary company data
// (MFA TOTP secrets, the HR integration bearer credential) — on top of, not instead of, the
// AES-256 Firestore/Cloud Storage already apply to everything at rest by default.
const algorithm = 'aes-256-gcm';
const ivLength = 12;
const authTagLength = 16;
const encryptedPrefix = 'enc:v1:';

// A dedicated LMS_FIELD_ENCRYPTION_KEY is optional. When it isn't set, the AES key is derived
// from LMS_JWT_SECRET instead (already required for the server to boot at all — see
// requireEnv('LMS_JWT_SECRET') in server.ts), via scrypt with a context string distinct from any
// other use of that secret. This means shipping field-level encryption never introduces a NEW way
// for a deployment to fail to start just because one more environment variable wasn't set.
// Operators who want field encryption on its own independently rotatable secret can still set
// LMS_FIELD_ENCRYPTION_KEY explicitly.
let cachedKey: Buffer | null = null;
function resolveEncryptionKey(): Buffer {
  if (cachedKey) {
    return cachedKey;
  }

  const configuredKey = process.env['LMS_FIELD_ENCRYPTION_KEY']?.trim();
  const source = configuredKey || process.env['LMS_JWT_SECRET']?.trim();
  if (!source) {
    throw new Error('Missing LMS_FIELD_ENCRYPTION_KEY or LMS_JWT_SECRET environment variable.');
  }

  cachedKey = scryptSync(source, 'lms-field-encryption-v1', 32);
  return cachedKey;
}

export function encryptSecret(plaintext: string): string {
  const key = resolveEncryptionKey();
  const iv = randomBytes(ivLength);
  const cipher = createCipheriv(algorithm, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return encryptedPrefix + Buffer.concat([iv, authTag, ciphertext]).toString('base64');
}

export function isEncryptedSecret(value: string): boolean {
  return value.startsWith(encryptedPrefix);
}

// A value stored before field-level encryption shipped (or before a given field started using
// it) has no encryptedPrefix and is returned as-is rather than rejected — it keeps working until
// the next save re-encrypts it, the same "legacy value tolerated until next write" convention
// already used elsewhere in this app (e.g. normalizeData's per-field defaulting).
export function decryptSecret(value: string): string {
  if (!isEncryptedSecret(value)) {
    return value;
  }

  const key = resolveEncryptionKey();
  const raw = Buffer.from(value.slice(encryptedPrefix.length), 'base64');
  const iv = raw.subarray(0, ivLength);
  const authTag = raw.subarray(ivLength, ivLength + authTagLength);
  const ciphertext = raw.subarray(ivLength + authTagLength);
  const decipher = createDecipheriv(algorithm, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
