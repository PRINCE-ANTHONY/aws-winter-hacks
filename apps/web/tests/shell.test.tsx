// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  createApiClient,
  type ModuleDescriptor,
  type ModuleProps,
  type OverviewResponse,
} from '@winterwise/contracts';
import { weatherClear, plan20000840 } from '@winterwise/contracts/fixtures';
import { App, moduleList, resolveRoute } from '../src/shell/App';

const now = () => plan20000840.nowMs;
const overview: OverviewResponse = {
  selectedTripId: 'trip',
  isTracked: false,
  serverTimeMs: now(),
  announcements: [],
  terraces: [],
  weather: weatherClear.snapshot,
  plan: null,
  resolvedTrip: {
    owner: 'device',
    tripId: 'trip',
    name: '<img src=x onerror=alert(1)>',
    timeZone: 'Asia/Kolkata',
    targetMs: plan20000840.targetMs,
    campusBufferMin: 10,
    marginMin: 0,
    transfers: [],
    rev: 1,
    inputRevision: 1,
    structuralRev: 1,
    planRevision: 0,
    createdAtMs: now(),
    expireAt: now() + 864000000,
    outboundLegs: plan20000840.legs,
    returnLegs: [],
  },
};
function setup(getOverview = vi.fn(async () => overview), descriptors: ModuleDescriptor[] = moduleList) {
  const api = { ...createApiClient({ baseUrl: 'https://test.invalid' }), getOverview };
  render(<App api={api} now={now} descriptors={descriptors} />);
  return api;
}
afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('web shell', () => {
  it('renders the public module descriptors without injecting fallback HTML', async () => {
    history.replaceState(null, '', '/#/sunside');
    setup();
    expect(await screen.findByText(/Local estimate/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Trips' })).toBeTruthy();
  });
  it('provides the four contract routes while H’s list is empty and falls back on unknown routes', () => {
    expect(moduleList.map((m) => m.id).sort()).toEqual(['dhoopshift', 'fogbudget', 'fogmode', 'sunside']);
    for (const { id } of moduleList) expect(resolveRoute('#/' + id, moduleList)).toEqual(id);
    expect(resolveRoute('#/unknown', moduleList)).toBe('overview');
    expect(resolveRoute('#/__proto__', moduleList)).toBe('overview');
  });

  it('supports deep links, renders safe text and passes the public props into a component', async () => {
    history.replaceState(null, '', '/#/fogbudget');
    const seen = vi.fn();
    function Probe(props: ModuleProps) {
      seen(props);
      return <p>{props.trip.name}</p>;
    }
    const api = setup(undefined, [{ id: 'fogbudget', title: 'FogBudget', icon: 'F', Component: Probe }]);
    expect(await screen.findByText(overview.resolvedTrip!.name)).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
    expect(seen).toHaveBeenCalledWith({
      trip: overview.resolvedTrip,
      weather: overview.weather,
      hourly: undefined,
      terraces: [],
      api,
      now,
      plan: undefined,
    });
    expect(screen.getByRole('link', { name: 'FogBudget' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('link', { name: 'Overview' }));
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy();
  });

  it('does not call the module without a trip or weather', async () => {
    history.replaceState(null, '', '/#/sunside');
    setup(vi.fn(async () => ({ ...overview, resolvedTrip: null, weather: null })));
    expect(await screen.findByText(/select a trip/i)).toBeTruthy();
  });

  it('keeps navigation after an unavailable API and recovers on retry', async () => {
    const getOverview = vi.fn(async () => overview).mockRejectedValueOnce(new Error('private detail'));
    setup(getOverview);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByText(/private detail/)).toBeNull();
    expect(screen.getByRole('link', { name: 'SunSide' })).toBeTruthy();
    fireEvent.click(retry);
    expect(await screen.findByText(overview.resolvedTrip!.name)).toBeTruthy();
    expect(getOverview).toHaveBeenCalledTimes(2);
  });

  it('loads live Fog Mode status via the public loader without injecting HTML', async () => {
    history.replaceState(null, '', '/#/fogmode');
    const getFogModeStatus = vi.fn(async (tripId: string) => ({
      tripId,
      active: true,
      state: 'ACTIVE' as const,
      generation: 1,
      epoch: 0,
      band: 'On track' as const,
      pRounded5: 85,
      bandOnly: false,
      sourceLabel: 'live tracker test feed',
      dataAgeMin: 1,
      heartbeatAtMs: now(),
      stopReason: null,
      progress: null,
      tracks: [],
      alternatives: [],
      alternativesStatus: 'no_matches' as const,
    }));
    const api = {
      ...createApiClient({ baseUrl: 'https://test.invalid' }),
      getOverview: vi.fn(async () => overview),
      getFogModeStatus,
    };
    render(<App api={api} now={now} />);
    expect(await screen.findByText(/85% \(On track\)/)).toBeTruthy();
    expect(getFogModeStatus).toHaveBeenCalledWith('trip');
    expect(screen.getByText(/live tracker test feed/)).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  it('loads live terraces for DhoopShift via the public loader when return time is set', async () => {
    history.replaceState(null, '', '/#/dhoopshift');
    const tripWithReturn = {
      ...overview.resolvedTrip!,
      expectedReturnMs: plan20000840.targetMs + 4 * 3600000,
      terraceId: 'terr-1',
    };
    const listTerraces = vi.fn(async () => ({
      items: [
        {
          terraceId: 'terr-1',
          name: 'Roof',
          lat: 12.97,
          lon: 77.59,
          rotationDeg: 0,
          widthMeters: 10,
          depthMeters: 10,
          gridStepMeters: 1,
          boxes: [],
          rev: 1,
          updatedAtMs: now(),
        },
      ],
    }));
    const hourlyWeather = [
      {
        timeMs: plan20000840.targetMs + 3600000,
        dniWm2: 500,
        cloudCoverPct: 10,
        visibilityMetres: 10000,
        precipProbPct: 0,
      },
    ];
    const api = {
      ...createApiClient({ baseUrl: 'https://test.invalid' }),
      getOverview: vi.fn(async () => ({ ...overview, resolvedTrip: tripWithReturn, hourlyWeather })),
      listTerraces,
    };
    render(<App api={api} now={now} />);
    await waitFor(() => expect(listTerraces).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText(/pending load via loadDhoopShiftView/i)).toBeNull());
    await waitFor(() => expect(screen.queryByText(/hourly weather series missing/i)).toBeNull());
  });
});
