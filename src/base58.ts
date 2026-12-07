// Base58 (the Bitcoin alphabet Solana uses) for 32-byte addresses. Dependency-free.

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const INDEX = new Map([...ALPHABET].map((char, index) => [char, index]));

export function base58Encode(bytes: Uint8Array): string {
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i += 1) {
      carry += digits[i] << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = '';
  for (let i = 0; i < bytes.length && bytes[i] === 0; i += 1) out += '1';
  for (let i = digits.length - 1; i >= 0; i -= 1) out += ALPHABET[digits[i]];
  return out;
}

/** The bytes of a canonical base58 string, or `null` (bad character, or not the canonical form). */
export function base58Decode(text: string): Uint8Array | null {
  if (typeof text !== 'string' || text.length === 0 || text.length > 128) return null;
  const bytes: number[] = [];
  for (const char of text) {
    const digit = INDEX.get(char);
    if (digit === undefined) return null;
    let carry = digit;
    for (let i = 0; i < bytes.length; i += 1) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (let i = 0; i < text.length && text[i] === '1'; i += 1) bytes.push(0);
  const out = Uint8Array.from(bytes.reverse());
  return base58Encode(out) === text ? out : null;
}

/** A canonical base58 string of exactly 32 bytes: a Solana address. */
export function isAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 32 && value.length <= 44 && base58Decode(value)?.length === 32;
}
