import { describe, expect, it } from 'vitest';
import {
  deriveStreamKey,
  drawStandardNormal,
  drawUniform,
  invNormal,
  normalCdf,
  philox4x32_10,
  sha256Hex,
} from '../../src/sim/rng';

describe('counter-based RNG and inverse-normal (spec 7.2)', () => {
  it('matches published FIPS 180-4 SHA-256 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('matches published Random123 Philox4x32-10 known-answer test vectors', () => {
    expect(philox4x32_10([0, 0, 0, 0], [0, 0])).toEqual([
      0x6627e8d5,
      0xe169c58d,
      0xbc57ac4c,
      0x9b00dbd8,
    ]);
    // Random123 official pi KAT vector
    expect(
      philox4x32_10(
        [0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344],
        [0xa4093822, 0x299f31d0],
      ),
    ).toEqual([0xd16cfe09, 0x94fdcceb, 0x5001e420, 0x24126ea1]);
    // Verify max uint32 counter/key against exact BigInt reference
    const bigPhilox = (ctr: number[], key: number[]): number[] => {
      const MASK = 0xffffffffn;
      let [c0, c1, c2, c3] = ctr.map((v) => BigInt(v >>> 0));
      let [k0, k1] = key.map((v) => BigInt(v >>> 0));
      for (let r = 0; r < 10; r++) {
        const p0 = 0xd2511f53n * c0;
        const p1 = 0xcd9e8d57n * c2;
        [c0, c1, c2, c3] = [
          ((p1 >> 32n) ^ c1 ^ k0) & MASK,
          p1 & MASK,
          ((p0 >> 32n) ^ c3 ^ k1) & MASK,
          p0 & MASK,
        ];
        k0 = (k0 + 0x9e3779b9n) & MASK;
        k1 = (k1 + 0xbb67ae85n) & MASK;
      }
      return [Number(c0), Number(c1), Number(c2), Number(c3)];
    };
    const maxCtr = [0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff] as const;
    const maxKey = [0xffffffff, 0xffffffff] as const;
    expect(philox4x32_10(maxCtr, maxKey)).toEqual(bigPhilox([...maxCtr], [...maxKey]));
  });

  it('derives distinct keys with length prefixing (no concatenation collisions)', () => {
    const k1 = deriveStreamKey('v3.7', 'ab', 'c', 'duration');
    const k2 = deriveStreamKey('v3.7', 'a', 'bc', 'duration');
    expect(k1).not.toEqual(k2);
  });

  it('returns deterministic draws strictly in (0, 1) independent of call order', () => {
    const keyA = deriveStreamKey('v3.7', 'seed-1', 'leg-a', 'duration');
    const keyB = deriveStreamKey('v3.7', 'seed-1', 'leg-b', 'duration');

    const a0First = drawUniform(keyA, 0);
    const a1999First = drawUniform(keyA, 1999);
    // Draw from leg-b and other indices first; leg-a draws must be identical
    void drawUniform(keyB, 42);
    void drawUniform(keyB, 0);
    expect(drawUniform(keyA, 0)).toBe(a0First);
    expect(drawUniform(keyA, 1999)).toBe(a1999First);

    for (let i = 0; i < 5000; i++) {
      const u = drawUniform(keyA, i);
      expect(u).toBeGreaterThan(0);
      expect(u).toBeLessThan(1);
    }
  });

  it('ensures trial indices 0..1999 match prefix of 0..4999 across streams', () => {
    const key = deriveStreamKey('v3.7', 'seed-prefix', 'leg-road-1', 'duration');
    const full = Array.from({ length: 5000 }, (_, i) => drawStandardNormal(key, i));
    const sub = Array.from({ length: 2000 }, (_, i) => drawStandardNormal(key, i));
    expect(sub).toEqual(full.slice(0, 2000));
  });

  it('matches standard normal CDF and inverse-normal published vectors', () => {
    expect(invNormal(0.5)).toBeCloseTo(0, 12);
    expect(invNormal(0.8413447460685429)).toBeCloseTo(1, 9);
    expect(invNormal(0.15865525393145707)).toBeCloseTo(-1, 9);
    expect(invNormal(0.95)).toBeCloseTo(1.6448536269514722, 9);
    expect(invNormal(0.975)).toBeCloseTo(1.959963984540054, 9);
    expect(invNormal(0.025)).toBeCloseTo(-1.959963984540054, 9);
    expect(invNormal(0.995)).toBeCloseTo(2.5758293035489004, 9);

    expect(normalCdf(0)).toBeCloseTo(0.5, 12);
    expect(normalCdf(1)).toBeCloseTo(0.8413447460685429, 12);
    expect(normalCdf(-1)).toBeCloseTo(0.15865525393145707, 12);
    expect(normalCdf(1.959963984540054)).toBeCloseTo(0.975, 12);
    expect(normalCdf(-4)).toBeCloseTo(3.167124183311998e-5, 11);

    // Round-trip accuracy across interior and tails
    for (const u of [1e-6, 1e-4, 0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 1 - 1e-4, 1 - 1e-6]) {
      expect(normalCdf(invNormal(u))).toBeCloseTo(u, 10);
    }
  });

  it('rejects invNormal outside (0, 1)', () => {
    expect(() => invNormal(0)).toThrow();
    expect(() => invNormal(1)).toThrow();
    expect(() => invNormal(-0.1)).toThrow();
    expect(() => invNormal(1.1)).toThrow();
    expect(() => invNormal(Number.NaN)).toThrow();
  });
});
