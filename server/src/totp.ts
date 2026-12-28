import { createHmac, randomBytes } from 'node:crypto';

// RFC 6238 TOTP (built on RFC 4226 HOTP), implemented from scratch on Node's built-in crypto —
// no otplib/speakeasy dependency. Compatible with Google Authenticator, Microsoft Authenticator,
// Authy and any other standard authenticator app.
const base32Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const totpStepSeconds = 30;
const totpDigits = 6;

function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += base32Alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += base32Alphabet[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const index = base32Alphabet.indexOf(char);
    if (index === -1) {
      continue;
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

// 20 random bytes (160 bits) is the conventional HOTP/TOTP secret length — RFC 4226 recommends
// at least 128 bits.
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

function computeTotpCode(secretBase32: string, counter: number): string {
  const key = base32Decode(secretBase32);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', key).update(counterBuffer).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary = ((hmac[offset]! & 0x7f) << 24)
    | ((hmac[offset + 1]! & 0xff) << 16)
    | ((hmac[offset + 2]! & 0xff) << 8)
    | (hmac[offset + 3]! & 0xff);
  return (binary % 10 ** totpDigits).toString().padStart(totpDigits, '0');
}

// Accepts one step of clock drift either way (±30s), the conventional TOTP verification window —
// without it, a device clock that's merely a few seconds off the server's would fail every code.
export function verifyTotpCode(secretBase32: string, code: string, atTimeMs = Date.now()): boolean {
  const normalizedCode = code.trim();
  if (!/^\d{6}$/.test(normalizedCode)) {
    return false;
  }

  const counter = Math.floor(atTimeMs / 1000 / totpStepSeconds);
  return [0, -1, 1].some((drift) => computeTotpCode(secretBase32, counter + drift) === normalizedCode);
}

export function buildTotpAuthUri(params: { secretBase32: string; accountLabel: string; issuer: string }): string {
  const encodedLabel = encodeURIComponent(`${params.issuer}:${params.accountLabel}`);
  const encodedIssuer = encodeURIComponent(params.issuer);
  return `otpauth://totp/${encodedLabel}?secret=${params.secretBase32}&issuer=${encodedIssuer}&algorithm=SHA1&digits=${totpDigits}&period=${totpStepSeconds}`;
}

// One-time recovery codes for when the authenticator device is lost — shown once at enrollment
// (and never again), stored only as sha256 hashes (see hashBackupCode), each consumed the first
// time it's used.
export function generateBackupCodes(count = 8): string[] {
  return Array.from({ length: count }, () => {
    const raw = randomBytes(5).toString('hex').toUpperCase();
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}

export function normalizeBackupCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-F0-9]/g, '');
}
