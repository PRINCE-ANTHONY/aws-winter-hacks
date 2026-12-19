// Counter-based deterministic PRNG (Philox4x32-10, Salmon et al. 2011),
// pure-TS SHA-256 stream-key derivation (FIPS 180-4), normal CDF, and inverse-normal.
// Zero Node-specific APIs: identical results in Node.js, Lambda, and browser.

export type DrawType = 'common' | 'duration' | 'delay' | 'wait' | 'transfer' | 'remaining';
export type PhiloxKey = readonly [number, number];
export type PhiloxCounter = readonly [number, number, number, number];
export type PhiloxBlock = [number, number, number, number];

// FIPS 180-4 initial hash values and round constants
const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const UTF8 = new TextEncoder();

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Words(bytes: Uint8Array): Uint32Array {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  const hiBits = Math.floor(bitLen / 0x100000000);
  const loBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hiBits, false);
  view.setUint32(paddedLen - 4, loBits, false);

  const h = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3];
    let e = h[4], f = h[5], g = h[6], hh = h[7];

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  return h;
}

export function sha256Hex(input: string): string {
  const words = sha256Words(UTF8.encode(input));
  let out = '';
  for (let i = 0; i < words.length; i++) {
    out += words[i].toString(16).padStart(8, '0');
  }
  return out;
}

// Philox4x32-10 constants (Random123 reference implementation)
const PHILOX_M0 = 0xd2511f53;
const PHILOX_M1 = 0xcd9e8d57;
const PHILOX_W0 = 0x9e3779b9;
const PHILOX_W1 = 0xbb67ae85;

function mulhilo32(a: number, b: number): [number, number] {
  const ua = a >>> 0;
  const ub = b >>> 0;
  const lo = Math.imul(ua, ub) >>> 0;
  const ah = ua >>> 16;
  const al = ua & 0xffff;
  const bh = ub >>> 16;
  const bl = ub & 0xffff;
  const p0 = al * bl;
  const p1 = al * bh;
  const p2 = ah * bl;
  const p3 = ah * bh;
  const mid = (p0 >>> 16) + (p1 & 0xffff) + (p2 & 0xffff);
  const hi = (p3 + (p1 >>> 16) + (p2 >>> 16) + (mid >>> 16)) >>> 0;
  return [hi, lo];
}

export function philox4x32_10(ctr: PhiloxCounter, key: PhiloxKey): PhiloxBlock {
  let c0 = ctr[0] >>> 0;
  let c1 = ctr[1] >>> 0;
  let c2 = ctr[2] >>> 0;
  let c3 = ctr[3] >>> 0;
  let k0 = key[0] >>> 0;
  let k1 = key[1] >>> 0;

  for (let round = 0; round < 10; round++) {
    const [hi0, lo0] = mulhilo32(PHILOX_M0, c0);
    const [hi1, lo1] = mulhilo32(PHILOX_M1, c2);
    const n0 = (hi1 ^ c1 ^ k0) >>> 0;
    const n1 = lo1;
    const n2 = (hi0 ^ c3 ^ k1) >>> 0;
    const n3 = lo0;
    c0 = n0;
    c1 = n1;
    c2 = n2;
    c3 = n3;
    k0 = (k0 + PHILOX_W0) >>> 0;
    k1 = (k1 + PHILOX_W1) >>> 0;
  }

  return [c0, c1, c2, c3];
}

export interface StreamKey {
  readonly key: PhiloxKey;
  readonly nonce0: number;
  readonly nonce1: number;
}

function encodeLengthPrefixed(parts: readonly string[]): Uint8Array {
  const encoded = parts.map((p) => UTF8.encode(p));
  let total = 0;
  for (const e of encoded) total += 4 + e.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let pos = 0;
  for (const e of encoded) {
    view.setUint32(pos, e.length, false);
    pos += 4;
    out.set(e, pos);
    pos += e.length;
  }
  return out;
}

/**
 * Derives a collision-resistant Philox4x32-10 stream key + 64-bit domain nonce
 * indexed by (modelVersion, seed, entityId, drawType).
 */
export function deriveStreamKey(
  modelVersion: string,
  seed: string,
  entityId: string,
  drawType: DrawType,
): StreamKey {
  const digest = sha256Words(encodeLengthPrefixed([modelVersion, seed, entityId, drawType]));
  return {
    key: [digest[0], digest[1]],
    nonce0: digest[2],
    nonce1: digest[3],
  };
}

const INV_TWO_POW_53 = 1 / 9007199254740992; // 2^-53
const TWO_POW_26 = 67108864;

/**
 * Draws a deterministic uniform float strictly in (0, 1) for the given stream and trial index.
 */
export function drawUniform(stream: StreamKey, trialIndex: number): number {
  if (!Number.isInteger(trialIndex) || trialIndex < 0 || trialIndex > 0xffffffff) {
    throw new RangeError(`trialIndex must be a uint32 integer, got ${trialIndex}`);
  }
  const [r0, r1] = philox4x32_10([trialIndex, 0, stream.nonce0, stream.nonce1], stream.key);
  const hi = r0 >>> 5; // 27 bits
  const lo = r1 >>> 6; // 26 bits
  return (hi * TWO_POW_26 + lo + 0.5) * INV_TWO_POW_53;
}

// Acklam inverse normal rational approximation + 1 Halley refinement step (~1e-15 accuracy)
const A1 = -3.969683028665376e+01;
const A2 =  2.209460984245205e+02;
const A3 = -2.759285104469687e+02;
const A4 =  1.383577518672690e+02;
const A5 = -3.066479806614716e+01;
const A6 =  2.506628277459239e+00;

const B1 = -5.447609879822406e+01;
const B2 =  1.615858368580409e+02;
const B3 = -1.556989798598866e+02;
const B4 =  6.680131188771972e+01;
const B5 = -1.328068155288572e+01;

const C1 = -7.784894002430293e-03;
const C2 = -3.223964580411365e-01;
const C3 = -2.400758277161838e+00;
const C4 = -2.549732539343734e+00;
const C5 =  4.374664141464968e+00;
const C6 =  2.938163982698783e+00;

const D1 =  7.784695709041462e-03;
const D2 =  3.224671290700398e-01;
const D3 =  2.445134137142996e+00;
const D4 =  3.754408661907416e+00;

const P_LOW = 0.02425;
const P_HIGH = 1 - P_LOW;
const LOG_SQRT_2PI = 0.91893853320467274178;

function standardNormalPdf(z: number): number {
  return Math.exp(-0.5 * z * z - LOG_SQRT_2PI);
}

/**
 * Standard normal CDF Φ(z) to ~1e-15 accuracy across the real line.
 * Uses Marsaglia's positive-term series for |z| < 2 and Laplace's continued fraction for |z| >= 2.
 */
export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) {
    if (z === Number.POSITIVE_INFINITY) return 1;
    if (z === Number.NEGATIVE_INFINITY) return 0;
    throw new RangeError(`normalCdf input must be finite or infinite, got ${z}`);
  }
  if (z === 0) return 0.5;
  const absZ = Math.abs(z);
  const phi = standardNormalPdf(absZ);

  if (absZ < 2.0) {
    const q = absZ * absZ;
    let sum = absZ;
    let term = absZ;
    for (let i = 3; i < 100; i += 2) {
      term *= q / i;
      const next = sum + term;
      if (next === sum) break;
      sum = next;
    }
    const tailOffset = sum * phi;
    return z > 0 ? 0.5 + tailOffset : 0.5 - tailOffset;
  }

  // Upper tail Q(x) = φ(x) / (x + 1/(x + 2/(x + ...))) via backward recurrence
  const terms = absZ >= 8 ? 25 : 80;
  let cf = 0;
  for (let k = terms; k >= 1; k--) {
    cf = k / (absZ + cf);
  }
  const upperTail = phi / (absZ + cf);
  return z > 0 ? 1 - upperTail : upperTail;
}

/**
 * Pinned inverse standard normal Φ⁻¹(u) for u strictly in (0, 1).
 */
export function invNormal(u: number): number {
  if (!Number.isFinite(u) || u <= 0 || u >= 1) {
    throw new RangeError(`invNormal input must be strictly in (0, 1), got ${u}`);
  }
  if (u === 0.5) return 0;

  let x: number;
  if (u < P_LOW) {
    const q = Math.sqrt(-2 * Math.log(u));
    x = (((((C1 * q + C2) * q + C3) * q + C4) * q + C5) * q + C6) /
        ((((D1 * q + D2) * q + D3) * q + D4) * q + 1);
  } else if (u <= P_HIGH) {
    const q = u - 0.5;
    const r = q * q;
    x = (((((A1 * r + A2) * r + A3) * r + A4) * r + A5) * r + A6) * q /
        (((((B1 * r + B2) * r + B3) * r + B4) * r + B5) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - u));
    x = -(((((C1 * q + C2) * q + C3) * q + C4) * q + C5) * q + C6) /
         ((((D1 * q + D2) * q + D3) * q + D4) * q + 1);
  }

  // One Halley refinement step for full double precision
  const e = normalCdf(x) - u;
  const pdf = standardNormalPdf(x);
  if (pdf > 0) {
    const r = e / pdf;
    x = x - r / (1 + 0.5 * x * r);
  }
  return x;
}

export function drawStandardNormal(stream: StreamKey, trialIndex: number): number {
  return invNormal(drawUniform(stream, trialIndex));
}
