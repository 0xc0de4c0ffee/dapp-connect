/** Manifest reference validation for connector URIs (canonical CIDv1 or ./ path). */

const CID_BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const CID_DAG_CBOR = 0x71;
const CID_SHA2_256 = 0x12;

function readVarint(bytes: Uint8Array, offset: number): { value: number; offset: number } {
  let value = 0;
  let shift = 0;
  let index = offset;
  while (index < bytes.length) {
    const byte = bytes[index++]!;
    value += (byte & 0x7f) * 2 ** shift;
    if (!Number.isSafeInteger(value)) throw new Error('manifest reference is invalid');
    if ((byte & 0x80) === 0) {
      if (shift > 0 && byte === 0) throw new Error('manifest reference is invalid');
      return { value, offset: index };
    }
    shift += 7;
    if (shift > 49) throw new Error('manifest reference is invalid');
  }
  throw new Error('manifest reference is invalid');
}

/** Validate a canonical base32 CIDv1 dag-cbor reference with a sha2-256 digest. */
function validManifestCid(value: string): boolean {
  if (!value.startsWith('b')) return false;
  const body = value.slice(1);
  if (!body) return false;
  let bits = 0;
  let accumulator = 0;
  const bytes: number[] = [];
  for (const character of body) {
    const digit = CID_BASE32.indexOf(character);
    if (digit < 0) return false;
    accumulator = (accumulator << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bytes.push((accumulator >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits >= 5 || (accumulator & ((1 << bits) - 1)) !== 0) return false;
  const binary = Uint8Array.from(bytes);
  try {
    const version = readVarint(binary, 0);
    if (version.value !== 1) return false;
    const codec = readVarint(binary, version.offset);
    if (codec.value !== CID_DAG_CBOR) return false;
    const hash = readVarint(binary, codec.offset);
    if (hash.value !== CID_SHA2_256) return false;
    const length = readVarint(binary, hash.offset);
    return length.value === 32 && binary.length === length.offset + 32;
  } catch {
    return false;
  }
}

export function normalizeManifest(value: string): string {
  if (typeof value !== 'string' || !value) {
    throw new Error('manifest reference is invalid');
  }
  if (value.startsWith('./')) {
    const path = value.slice(2);
    const segments = path.split('/');
    // The URI query is decoded once before this check. A remaining percent
    // escape can be decoded again by a URL/gateway and change path segments.
    if (!path || path.includes('%') || path.includes('..') ||
        path.includes('?') || path.includes('#') ||
        path.includes('\\') || path.startsWith('/') ||
        /[\u0000-\u001f\u007f]/.test(path) ||
        segments.some((segment) => !segment || segment === '.')) {
      throw new Error('manifest path is invalid');
    }
    return value;
  }
  if (validManifestCid(value)) return value;
  throw new Error('manifest reference is invalid');
}

