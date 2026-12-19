import { describe, expect, it } from 'vitest';
import {
  copulaZ,
  fogFactorG,
  gtfsBusTriangle,
  liveEtaBusTriangle,
  minutesToMs,
  railDelayTriangle,
  roadLegTriangle,
  triangularCdf,
  triangularInv,
  triangularMean,
} from '../../src/sim/distributions';
import { deriveStreamKey, drawStandardNormal } from '../../src/sim/rng';
import { weatherFactor } from '../../src/sim/weather';

describe('distributions, copula, fog factor G, and weatherFactor (spec 7.3 & 16)', () => {
  it('converts minutes to ms with single rounding', () => {
    expect(minutesToMs(5)).toBe(300_000);
    expect(minutesToMs(0.1)).toBe(6_000);
    expect(minutesToMs(1.0005)).toBe(60_030);
  });

  it('matches road leg worked check: m=20, M=40, f=1 -> (20,28,50), P95=44.2554, w=0.20 -> 53.1065, F(40)=84.85%', () => {
    const tri = roadLegTriangle(20, 40, 1);
    expect(tri).toEqual({ low: 20, mode: 28, high: 50 });

    const p95 = triangularInv(0.95, tri.low, tri.mode, tri.high);
    expect(p95).toBeCloseTo(44.2554, 4);
    expect(p95).toBeGreaterThan(40); // P95 can exceed f * M!

    const p95Weather = p95 * (1 + 0.2);
    expect(p95Weather).toBeCloseTo(53.1065, 4);

    const cdfAtM = triangularCdf(40, tri.low, tri.mode, tri.high);
    expect(cdfAtM).toBeCloseTo(0.8485, 4);
  });

  it('applies bus raw DRIVE factor f=1.5 once', () => {
    const tri = roadLegTriangle(20, 40, 1.5);
    expect(tri).toEqual({ low: 30, mode: 42, high: 75 });
  });

  it('matches GTFS bus worked check: S=30 -> mean 32.5, with w=0.20 -> mean 39.0', () => {
    const tri = gtfsBusTriangle(30);
    expect(tri).toEqual({ low: 28.5, mode: 30, high: 39 });
    expect(triangularMean(tri)).toBeCloseTo(32.5, 10);
    expect(triangularMean(tri) * (1 + 0.2)).toBeCloseTo(39.0, 10);
  });

  it('computes live-ETA bus triangle (0.9E, E, E + max(5, 0.4E))', () => {
    expect(liveEtaBusTriangle(10)).toEqual({ low: 9, mode: 10, high: 15 }); // max(5, 4) = 5
    expect(liveEtaBusTriangle(20)).toEqual({ low: 18, mode: 20, high: 28 }); // max(5, 8) = 8
  });

  it('provides rail delay defaults: metro (0,1,6), train (0,5,30)', () => {
    expect(railDelayTriangle('metro')).toEqual({ low: 0, mode: 1, high: 6 });
    expect(railDelayTriangle('train')).toEqual({ low: 0, mode: 5, high: 30 });
    expect(railDelayTriangle('metro', 2, 10)).toEqual({ low: 0, mode: 2, high: 10 });
  });

  it('returns constant low when high === low without evaluating inverse', () => {
    expect(triangularInv(0.001, 15, 15, 15)).toBe(15);
    expect(triangularInv(0.999, 15, 15, 15)).toBe(15);
    expect(triangularCdf(14.99, 15, 15, 15)).toBe(0);
    expect(triangularCdf(15, 15, 15, 15)).toBe(1);
    expect(triangularInv(0, 10, 10, 20)).toBe(10);
    expect(triangularInv(1, 10, 20, 20)).toBe(20);
  });

  it('rejects inconsistent triangle and road bounds', () => {
    expect(() => roadLegTriangle(40, 20, 1)).toThrow();
    expect(() => roadLegTriangle(-1, 20, 1)).toThrow();
    expect(() => triangularInv(0.5, 10, 5, 20)).toThrow();
    expect(() => triangularInv(0.5, 10, 25, 20)).toThrow();
    expect(() => triangularInv(0.5, -1, 5, 10)).toThrow();
    expect(() => railDelayTriangle('train', 10, 5)).toThrow();
  });

  it('computes Gaussian copula with rho = 0.6 and fog factor G with E[G] ≈ 1.00125', () => {
    const kCommon = deriveStreamKey('v3.7', 'copula-test', '_common', 'common');
    const k1 = deriveStreamKey('v3.7', 'copula-test', 'road-1', 'duration');
    const k2 = deriveStreamKey('v3.7', 'copula-test', 'road-2', 'duration');
    const n = 20000;
    let sumG = 0;
    let sumZ1 = 0;
    let sumZ2 = 0;
    let sumZ1Z2 = 0;
    for (let i = 0; i < n; i++) {
      const zc = drawStandardNormal(kCommon, i);
      const z1 = copulaZ(zc, drawStandardNormal(k1, i));
      const z2 = copulaZ(zc, drawStandardNormal(k2, i));
      sumG += fogFactorG(zc);
      sumZ1 += z1;
      sumZ2 += z2;
      sumZ1Z2 += z1 * z2;
    }
    const meanG = sumG / n;
    expect(meanG).toBeCloseTo(1.00125, 2);

    const m1 = sumZ1 / n;
    const m2 = sumZ2 / n;
    const cov = sumZ1Z2 / n - m1 * m2;
    expect(cov).toBeCloseTo(0.6, 1);
  });

  it('converts visibility metres to km once and matches all spec 7.3 weatherFactor thresholds', () => {
    // Visibility bands
    expect(weatherFactor(5000, 60)).toEqual({ w: 0, quality: 'full' });
    expect(weatherFactor(4999, 0)).toEqual({ w: 0.05, quality: 'full' });
    expect(weatherFactor(2000, 0)).toEqual({ w: 0.05, quality: 'full' });
    expect(weatherFactor(1999, 0)).toEqual({ w: 0.12, quality: 'full' });
    expect(weatherFactor(1000, 0)).toEqual({ w: 0.12, quality: 'full' });
    expect(weatherFactor(999, 0)).toEqual({ w: 0.2, quality: 'full' });
    expect(weatherFactor(500, 0)).toEqual({ w: 0.2, quality: 'full' });
    expect(weatherFactor(499, 0)).toEqual({ w: 0.3, quality: 'full' });
    expect(weatherFactor(200, 0)).toEqual({ w: 0.3, quality: 'full' });
    expect(weatherFactor(199, 0)).toEqual({ w: 0.4, quality: 'full' });

    // PM2.5 bands (smoothly changes at > 60, > 120, > 250)
    expect(weatherFactor(10000, 60)).toEqual({ w: 0, quality: 'full' });
    expect(weatherFactor(10000, 61)).toEqual({ w: 0.03, quality: 'full' });
    expect(weatherFactor(10000, 120)).toEqual({ w: 0.03, quality: 'full' });
    expect(weatherFactor(10000, 121)).toEqual({ w: 0.06, quality: 'full' });
    expect(weatherFactor(10000, 250)).toEqual({ w: 0.06, quality: 'full' });
    expect(weatherFactor(10000, 251)).toEqual({ w: 0.1, quality: 'full' });

    // Max sum cap guard (0.40 + 0.10 = 0.50), exact decimal (no 0.30000000000000004)
    expect(weatherFactor(100, 300)).toEqual({ w: 0.5, quality: 'full' });
    expect(weatherFactor(600, 300)).toEqual({ w: 0.3, quality: 'full' });

    // Partial & none quality (missing is never zero)
    expect(weatherFactor(800, null)).toEqual({ w: 0.2, quality: 'partial' });
    expect(weatherFactor(null, 140)).toEqual({ w: 0.06, quality: 'partial' });
    expect(weatherFactor(null, null)).toEqual({ w: 0, quality: 'none' });

    // Negative / non-finite rejected
    expect(() => weatherFactor(-1, 50)).toThrow();
    expect(() => weatherFactor(1000, -5)).toThrow();
    expect(() => weatherFactor(Number.NaN, 50)).toThrow();
  });
});
