import {
  HourlyWeatherSchema,
  WeatherSnapshotSchema,
  type HourlyWeather,
  type WeatherSnapshot,
} from '@winterwise/contracts';

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_BASE_URL = 'https://api.open-meteo.com/v1/forecast';
const DEFAULT_AIR_QUALITY_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';

export interface OpenMeteoFetchOptions {
  lat: number;
  lon: number;
  nowMs?: number;
  timeoutMs?: number;
  baseUrl?: string;
  airQualityBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface OpenMeteoWeatherResult {
  snapshot: WeatherSnapshot | null;
  hourly: HourlyWeather[] | undefined;
}

function asFiniteOrNull(value: unknown, min = 0, max = Number.POSITIVE_INFINITY): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res.ok) return null;
    const raw = (await res.json()) as unknown;
    return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches Open-Meteo scalar weather, preceding-hour UTC DNI series, AND air-quality pm2_5
 * in parallel (spec v3.7 §10.1, §12; Z live-test handoff).
 * Sets quality='full' when both visibilityMetres and pm25 are present.
 * Never persists raw payloads; returns safe { snapshot: null, hourly: undefined } on forecast error.
 */
export async function fetchOpenMeteoWeather(
  opts: OpenMeteoFetchOptions,
): Promise<OpenMeteoWeatherResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const baseUrl = opts.baseUrl ?? DEFAULT_BASE_URL;
  const airQualityBaseUrl = opts.airQualityBaseUrl ?? DEFAULT_AIR_QUALITY_URL;

  const forecastUrl = new URL(baseUrl);
  forecastUrl.searchParams.set('latitude', String(opts.lat));
  forecastUrl.searchParams.set('longitude', String(opts.lon));
  forecastUrl.searchParams.set('timezone', 'UTC');
  forecastUrl.searchParams.set('forecast_days', '2');
  forecastUrl.searchParams.set(
    'current',
    'visibility,cloud_cover,precipitation_probability,direct_normal_irradiance',
  );
  forecastUrl.searchParams.set(
    'hourly',
    'direct_normal_irradiance,cloud_cover,visibility,precipitation_probability',
  );

  const aqUrl = new URL(airQualityBaseUrl);
  aqUrl.searchParams.set('latitude', String(opts.lat));
  aqUrl.searchParams.set('longitude', String(opts.lon));
  aqUrl.searchParams.set('current', 'pm2_5');

  try {
    const [raw, aqRaw] = await Promise.all([
      fetchJsonWithTimeout(forecastUrl.toString(), timeoutMs, fetchImpl),
      fetchJsonWithTimeout(aqUrl.toString(), timeoutMs, fetchImpl),
    ]);
    if (!raw) return { snapshot: null, hourly: undefined };

    const current =
      typeof raw.current === 'object' && raw.current !== null
        ? (raw.current as Record<string, unknown>)
        : {};
    const aqCurrent =
      aqRaw && typeof aqRaw.current === 'object' && aqRaw.current !== null
        ? (aqRaw.current as Record<string, unknown>)
        : {};

    const visibilityMetres = asFiniteOrNull(current.visibility, 0);
    const cloudCoverPct = asFiniteOrNull(current.cloud_cover, 0, 100);
    const precipProbPct = asFiniteOrNull(current.precipitation_probability, 0, 100);
    const dniWm2 = asFiniteOrNull(current.direct_normal_irradiance, 0);
    // Prefer parallel air-quality endpoint pm2_5; fall back to inline current.pm2_5 if present.
    const pm25 = asFiniteOrNull(aqCurrent.pm2_5, 0) ?? asFiniteOrNull(current.pm2_5, 0);

    const hasAllKey = visibilityMetres !== null && pm25 !== null;
    const hasAny =
      visibilityMetres !== null ||
      pm25 !== null ||
      cloudCoverPct !== null ||
      precipProbPct !== null ||
      dniWm2 !== null;
    const quality: 'full' | 'partial' | 'none' = hasAllKey ? 'full' : hasAny ? 'partial' : 'none';

    const snapshotCandidate = WeatherSnapshotSchema.safeParse({
      lat: opts.lat,
      lon: opts.lon,
      fetchedAtMs: nowMs,
      visibilityMetres,
      pm25,
      cloudCoverPct,
      precipProbPct,
      dniWm2,
      source: 'open-meteo',
      quality,
    });

    const hourlyBlock =
      typeof raw.hourly === 'object' && raw.hourly !== null
        ? (raw.hourly as Record<string, unknown>)
        : null;
    const times = Array.isArray(hourlyBlock?.time) ? hourlyBlock.time : [];
    const dniArr = Array.isArray(hourlyBlock?.direct_normal_irradiance)
      ? hourlyBlock.direct_normal_irradiance
      : [];
    const cloudArr = Array.isArray(hourlyBlock?.cloud_cover) ? hourlyBlock.cloud_cover : [];
    const visArr = Array.isArray(hourlyBlock?.visibility) ? hourlyBlock.visibility : [];
    const precipArr = Array.isArray(hourlyBlock?.precipitation_probability)
      ? hourlyBlock.precipitation_probability
      : [];

    const hourlyItems: HourlyWeather[] = [];
    for (let i = 0; i < times.length; i++) {
      const tRaw = times[i];
      if (typeof tRaw !== 'string') continue;
      // Open-Meteo hourly timestamps are UTC strings without trailing Z when timezone=UTC.
      const iso = tRaw.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(tRaw) ? tRaw : `${tRaw}Z`;
      const timeMs = Date.parse(iso);
      if (!Number.isFinite(timeMs)) continue;

      const parsed = HourlyWeatherSchema.safeParse({
        timeMs,
        dniWm2: asFiniteOrNull(dniArr[i], 0),
        cloudCoverPct: asFiniteOrNull(cloudArr[i], 0, 100),
        visibilityMetres: asFiniteOrNull(visArr[i], 0),
        precipProbPct: asFiniteOrNull(precipArr[i], 0, 100),
      });
      if (parsed.success) hourlyItems.push(parsed.data);
    }

    return {
      snapshot: snapshotCandidate.success ? snapshotCandidate.data : null,
      hourly: hourlyItems.length > 0 ? hourlyItems : undefined,
    };
  } catch {
    return { snapshot: null, hourly: undefined };
  }
}

