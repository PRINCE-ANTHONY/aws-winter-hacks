// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createApiClient, type Announcement, type OverviewResponse } from '@winterwise/contracts';
import { plan20000840, weatherClear } from '@winterwise/contracts/fixtures';
import {
  computeWishMeteor,
  daylightAlpha,
  snowFade,
  starsOpacity,
  stepPhase,
  WISH_DURATION_MS,
} from '../src/overview/atlantic/motion';
import { sortNoticesByImportance } from '../src/overview/Overview';
import { App } from '../src/shell/App';

const now = () => plan20000840.nowMs;
const sampleOverview: OverviewResponse = {
  selectedTripId: 'trip',
  isTracked: false,
  serverTimeMs: now(),
  announcements: [],
  terraces: [],
  weather: weatherClear.snapshot,
  plan: {
    tripId: 'trip',
    planRevision: 1,
    inputRevision: 1,
    direction: 'outbound',
    dataTimeMs: now(),
    chosenDepartureMs: plan20000840.targetMs - 45 * 60_000,
    manualChoice: false,
    qualityLabel: 'Local estimate',
    modelVersion: 'test',
    w: 0.2,
    wQuality: 'full',
    seed: 'seed',
    legFetchTimesMs: {},
    approximate: false,
    converged: true,
  },
  resolvedTrip: {
    owner: 'device',
    tripId: 'trip',
    name: 'Morning to campus',
    timeZone: 'Asia/Kolkata',
    targetMs: plan20000840.targetMs,
    campusBufferMin: 10,
    marginMin: 0,
    transfers: [],
    rev: 1,
    inputRevision: 1,
    structuralRev: 1,
    planRevision: 1,
    createdAtMs: now(),
    expireAt: now() + 864000000,
    outboundLegs: plan20000840.legs,
    returnLegs: [],
  },
};

afterEach(() => {
  cleanup();
  window.localStorage?.clear?.();
  document.documentElement.removeAttribute('data-theme');
  document.body.classList.remove('still');
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('Atlantic Dusk & Dawn motion math', () => {
  it('computes exact Make a wish meteor geometry and lifetime bounds', () => {
    const start = 1000;
    expect(computeWishMeteor(999, start, 1200, false, 200)).toBeNull();
    expect(computeWishMeteor(start + WISH_DURATION_MS + 1, start, 1200, false, 200)).toBeNull();

    const mid = computeWishMeteor(start + 875, start, 1200, false, 200);
    expect(mid).not.toBeNull();
    const expectedSpan = Math.min(1200 * 0.4, 420);
    expect(mid!.f).toBeCloseTo(0.5, 5);
    expect(mid!.x).toBeCloseTo(1200 * 0.79, 5);
    expect(mid!.y).toBe(75);
    expect(mid!.dx).toBeCloseTo(1200 * 0.79 - expectedSpan * 0.5, 5);
    expect(mid!.dy).toBeCloseTo(75 + expectedSpan * 0.52 * 0.5, 5);
    expect(mid!.tailLen).toBeCloseTo(expectedSpan * 0.46, 4);

    const mobileMid = computeWishMeteor(start + 875, start, 390, true, 220);
    expect(mobileMid!.y).toBe(125);
  });

  it('handles 10 rapid theme reversals smoothly without leaving [0, 1]', () => {
    let s = { phase: 0, goal: 1, speed: 0 };
    for (let i = 0; i < 10; i++) {
      s = { ...s, goal: i % 2 === 0 ? 1 : 0 };
      for (let f = 0; f < 6; f++) {
        s = stepPhase(s, 0.016);
        expect(s.phase).toBeGreaterThanOrEqual(0);
        expect(s.phase).toBeLessThanOrEqual(1);
      }
    }
    expect(daylightAlpha(0)).toBe(0);
    expect(daylightAlpha(1)).toBe(1);
    expect(starsOpacity(0)).toBe(1);
    expect(starsOpacity(1)).toBe(0);
    expect(snowFade(0)).toBe(0);
    expect(snowFade(1)).toBe(1);
  });
});

describe('Dusk & Dawn UI integration', () => {
  it('mounts decorative canvas on Overview only, supports Make a wish / Clear snow / Pause without altering trip or theme state', async () => {
    const getOverview = vi.fn(async () => sampleOverview);
    const api = { ...createApiClient({ baseUrl: 'https://test.invalid' }), getOverview };
    render(<App api={api} now={now} mock />);

    expect(await screen.findByText('Morning to campus')).toBeTruthy();
    const canvas = document.querySelector('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas!.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelectorAll('[style]')).toHaveLength(0);

    const wishBtn = screen.getByRole('button', { name: 'Make a wish' });
    expect(wishBtn.getAttribute('type')).toBe('button');
    fireEvent.click(wishBtn);
    fireEvent.keyDown(wishBtn, { key: 'Enter' });
    fireEvent.keyDown(wishBtn, { key: ' ' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(getOverview).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Day mode' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(screen.getByRole('button', { name: 'Clear snow' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Pause animation' }));
    expect(document.body.classList.contains('still')).toBe(true);
    expect(screen.getByRole('button', { name: 'Play animation' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Auto theme' }));
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Trips' }));
    expect(await screen.findByRole('heading', { name: 'Trips' })).toBeTruthy();
    expect(document.querySelector('canvas')).toBeNull();
  });

  it('sorts notices by importance then receivedAtMs descending', () => {
    const mk = (id: string, importance: Announcement['importance'], receivedAtMs: number): Announcement => ({
      id,
      rev: 1,
      originalText: id,
      source: 's',
      importance,
      verified: false,
      receivedAtMs,
      extractedFields: {},
      possibleConflictIds: [],
      comparisonStatus: 'ok',
    });
    const sorted = sortNoticesByImportance([
      mk('low-new', 'low', 500),
      mk('high-old', 'high', 100),
      mk('crit', 'critical', 50),
      mk('normal', 'normal', 900),
      mk('high-new', 'high', 400),
    ]);
    expect(sorted.map((n) => n.id)).toEqual(['crit', 'high-new', 'high-old', 'normal', 'low-new']);
  });

  it('stops on 401 revocation without silently calling createDevice', async () => {
    const createDevice = vi.fn();
    const getOverview = vi.fn().mockRejectedValue({ status: 401 });
    const api = { ...createApiClient({ baseUrl: 'https://test.invalid' }), getOverview, createDevice };
    render(<App api={api} now={now} />);
    expect(await screen.findByText('Session expired or revoked.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start a new session' })).toBeTruthy();
    expect(createDevice).not.toHaveBeenCalled();
  });

  it('renders the 50/80/95% FogBudget confidence ladder', async () => {
    history.replaceState(null, '', '/#/fogbudget');
    const api = {
      ...createApiClient({ baseUrl: 'https://test.invalid' }),
      getOverview: vi.fn(async () => sampleOverview),
    };
    render(<App api={api} now={now} />);
    expect(await screen.findByText('50% target')).toBeTruthy();
    expect(screen.getByText('80% target')).toBeTruthy();
    expect(screen.getByText('95% target')).toBeTruthy();
  });
});
