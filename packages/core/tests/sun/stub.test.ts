import { describe, expect, it } from 'vitest';
import { terraceLarge, terraceSmall, weatherClear } from '@winterwise/contracts/fixtures';
import { dhoopShiftPlan, sunFactorSeries, sunSideRecommend } from '../../src/sun';

describe('sun stubs (Cycle 0, owner: H)', () => {
  it('sunFactorSeries returns deterministic output', () => {
    const series = sunFactorSeries(weatherClear.hourly, 12.9716, 77.5946);
    expect(series.points).toHaveLength(weatherClear.hourly.length);
    expect(series.source).toBe('beam_ratio');
  });

  it('sunSideRecommend handles empty and populated segments', () => {
    expect(
      sunSideRecommend({
        segments: [],
        lat: 12.9716,
        lon: 77.5946,
        hourly: weatherClear.hourly,
        preference: 'winter_warmth',
      }).reason,
    ).toBe('unknown');

    expect(
      sunSideRecommend({
        segments: [
          // 07:00 IST on Dec 20 in Bengaluru is 4.42° altitude (<= 5° gate -> no_direct_sun);
          // 08:00 IST (hourly[1]) is 17.38° altitude, ESE azimuth ~120° -> sun is on the right when heading north.
          { legId: 'l1', durationMin: 10, lengthMeters: 1000, headingDeg: 0, timestampMs: weatherClear.hourly[1].timeMs },
        ],
        lat: 12.9716,
        lon: 77.5946,
        hourly: weatherClear.hourly,
        preference: 'winter_warmth',
      }).side,
    ).toBe('right');
  });

  it('dhoopShiftPlan flags shortcut by 336m diagonal rule', () => {
    expect(
      dhoopShiftPlan({
        terrace: terraceSmall,
        startMs: weatherClear.hourly[0].timeMs,
        endMs: weatherClear.hourly[2].timeMs,
        timeZone: 'Asia/Kolkata',
        hourly: weatherClear.hourly,
        helperSlots: [],
      }).usedShortcut,
    ).toBe(true);

    expect(
      dhoopShiftPlan({
        terrace: terraceLarge,
        startMs: weatherClear.hourly[0].timeMs,
        endMs: weatherClear.hourly[2].timeMs,
        timeZone: 'Asia/Kolkata',
        hourly: weatherClear.hourly,
        helperSlots: [],
      }).usedShortcut,
    ).toBe(false);
  });
});

