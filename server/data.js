// Live data from Open-Meteo (CAMS air quality + weather). No API key needed.
// Optional OpenAQ v3 ground-station enrichment when OPENAQ_API_KEY is set.
import { z } from 'zod';
import { cleanText } from './validate.js';

const AQ_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const WX_URL = 'https://api.open-meteo.com/v1/forecast';
const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const DEVANAGARI = /[\u0900-\u097F]/;
const REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';
const OPENAQ_URL = 'https://api.openaq.org/v3/locations';
const TTL_MS = 10 * 60 * 1000; // CAMS updates hourly; 10 min cache is plenty
const MAX_ENTRIES = 300;
const STALE_CUTOFF_MS = 24 * 3600_000;
const numberOrNull = z.number().finite().nullable();

function alignedHourlySeries(series, keys) {
  return series.superRefine((value, ctx) => {
    for (const key of keys) {
      if (value[key].length !== value.time.length) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'hourly array length does not match time' });
      }
    }
  });
}

const AirSchema = z.object({
  latitude: z.number().finite(),
  longitude: z.number().finite(),
  timezone: z.string(),
  utc_offset_seconds: z.number().finite(),
  hourly: alignedHourlySeries(z.object({
    time: z.array(z.string()),
    pm2_5: z.array(numberOrNull),
    pm10: z.array(numberOrNull),
    nitrogen_dioxide: z.array(numberOrNull),
    us_aqi: z.array(numberOrNull),
  }), ['pm2_5', 'pm10', 'nitrogen_dioxide', 'us_aqi']),
});

const WeatherSchema = z.object({
  hourly: alignedHourlySeries(z.object({
    time: z.array(z.string()),
    temperature_2m: z.array(numberOrNull),
    wind_speed_10m: z.array(numberOrNull),
    wind_direction_10m: z.array(numberOrNull),
    boundary_layer_height: z.array(numberOrNull),
    relative_humidity_2m: z.array(numberOrNull),
  }), ['temperature_2m', 'wind_speed_10m', 'wind_direction_10m', 'boundary_layer_height', 'relative_humidity_2m']),
  daily: z.object({
    sunrise: z.array(z.string()),
    sunset: z.array(z.string()),
  }),
});

const GeocodeSchema = z.object({
  results: z.array(z.object({
    name: z.string(),
    admin1: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    latitude: z.number().finite(),
    longitude: z.number().finite(),
    country_code: z.string().nullable().optional(),
  })).nullable().optional(),
});

const OpenAQLocationsSchema = z.object({
  results: z.array(z.object({
    id: z.number().int(),
    name: z.string().nullable().optional(),
    distance: z.number().finite().nullable().optional(),
    sensors: z.array(z.object({
      id: z.number().int(),
      parameter: z.object({
        id: z.number().int().optional(),
        name: z.string().nullable().optional(),
      }).nullable().optional(),
    })).nullable().optional(),
    coordinates: z.object({
      latitude: z.number().finite(),
      longitude: z.number().finite(),
    }).nullable().optional(),
    datetimeLast: z.object({ utc: z.string().nullable().optional() }).nullable().optional(),
  })).nullable().optional(),
});

const OpenAQLatestSchema = z.object({
  results: z.array(z.object({
    sensorsId: z.number().int(),
    value: z.number().finite(),
    datetime: z.object({ utc: z.string() }),
  })).nullable().optional(),
});

const unavailableStations = (reason, extra = {}) => ({
  available: false,
  reason,
  coverage: reason === 'not_configured' ? 'not_configured' : 'error',
  partial: false,
  totalFound: 0,
  staleCount: 0,
  items: [],
  ...extra,
});

const emptyStations = (reason, coverage, totalFound, staleCount) => ({
  available: true, reason, coverage, partial: false, totalFound, staleCount, items: [],
});

/** Locations with a PM2.5 sensor that reported after `cutoffMs`, nearest first. */
function freshCandidates(results, cutoffMs) {
  const candidates = [];
  let staleCount = 0;
  for (const loc of results) {
    const pmSensor = (loc.sensors ?? []).find((s) => s.parameter?.id === 2 || s.parameter?.name === 'pm25');
    if (!pmSensor || !loc.coordinates) continue;
    const lastMs = Date.parse(loc.datetimeLast?.utc ?? '');
    if (!Number.isFinite(lastMs) || lastMs < cutoffMs) {
      staleCount += 1;
      continue;
    }
    candidates.push({ loc, pmSensor });
  }
  candidates.sort((a, b) => (a.loc.distance ?? 1e9) - (b.loc.distance ?? 1e9));
  return { candidates, staleCount };
}

/** One station's /latest answer → a public item, `{ stale: true }` for an old reading, or null when absent. */
function stationReading(loc, pmSensor, latest, cutoffMs) {
  const hit = (latest.results ?? []).find((r) => r.sensorsId === pmSensor.id);
  const readingMs = Date.parse(hit?.datetime?.utc ?? '');
  if (!hit || typeof hit.value !== 'number' || hit.value < 0 || !Number.isFinite(readingMs) || readingMs < cutoffMs) {
    return hit ? { stale: true } : null;
  }
  return {
    id: loc.id,
    name: loc.name || 'Monitoring station',
    lat: loc.coordinates.latitude,
    lon: loc.coordinates.longitude,
    distanceKm: typeof loc.distance === 'number' ? Math.round((loc.distance / 1000) * 10) / 10 : null,
    pm25: Math.round(hit.value * 10) / 10,
    updatedAt: hit.datetime.utc,
  };
}

/** Combines per-station readings into the coverage summary the UI and engine expect. */
function stationsResult(readings, { totalFound, staleCount: listStale, aborted }) {
  const items = readings.filter((r) => r && !r.failed && !r.stale);
  const partial = readings.some((r) => r?.failed);
  const staleCount = listStale + readings.filter((r) => r?.stale).length;
  if (aborted && !items.length) return unavailableStations('timeout', { totalFound, staleCount });
  const coverage = !items.length
    ? (partial ? 'error' : 'stale_only')
    : (partial || staleCount > 0 ? 'partial' : 'live');
  return {
    available: true,
    reason: aborted ? 'timeout' : items.length ? 'ok' : 'no_recent_readings',
    coverage,
    partial: partial || aborted,
    totalFound,
    staleCount,
    items,
  };
}

function stationFailureReason(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  if (error?.code === 'UPSTREAM_SCHEMA_INVALID') return 'invalid_response';
  return Number.isInteger(error?.status) ? `http_${error.status}` : 'unreachable';
}

export function createDataSource(fetchImpl = fetch, { openaqKey = '', stationTimeoutMs = 2500 } = {}) {
  const cache = new Map();
  const inFlight = new Map();

  async function getJson(url, headers = {}, signal, schema) {
    const requestSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000);
    const res = await fetchImpl(url, { headers, signal: requestSignal });
    if (!res.ok) {
      const error = new Error(`Upstream ${new URL(url).host} returned ${res.status}`);
      error.status = res.status;
      throw error;
    }
    const json = await res.json();
    if (!schema) return json;
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      const fields = parsed.error.issues.slice(0, 3).map((issue) => issue.path.join('.') || 'response');
      const error = new Error(`Upstream ${new URL(url).host} returned an invalid response shape (${fields.join(', ')})`);
      error.code = 'UPSTREAM_SCHEMA_INVALID';
      throw error;
    }
    return parsed.data;
  }

  async function fetchStations(lat, lon, signal) {
    if (!openaqKey) return unavailableStations('not_configured');
    try {
      const hdrs = { 'x-api-key': openaqKey };
      const cutoffMs = Date.now() - STALE_CUTOFF_MS;
      const json = await getJson(
        `${OPENAQ_URL}?coordinates=${lat},${lon}&radius=15000&parameters_id=2&limit=25`,
        hdrs,
        signal,
        OpenAQLocationsSchema,
      );
      const results = json.results ?? [];
      const { candidates, staleCount } = freshCandidates(results, cutoffMs);
      if (!results.length) return emptyStations('no_stations', 'no_stations', 0, 0);
      if (!candidates.length) return emptyStations('no_recent_readings', 'stale_only', results.length, staleCount);

      // Each station's latest reading is a separate request; one failing marks the set partial.
      const readings = await Promise.all(candidates.slice(0, 6).map(async ({ loc, pmSensor }) => {
        try {
          const latest = await getJson(`${OPENAQ_URL}/${loc.id}/latest`, hdrs, signal, OpenAQLatestSchema);
          return stationReading(loc, pmSensor, latest, cutoffMs);
        } catch {
          return { failed: true };
        }
      }));
      return stationsResult(readings, { totalFound: results.length, staleCount, aborted: Boolean(signal?.aborted) });
    } catch (error) {
      return unavailableStations(stationFailureReason(error));
    }
  }

  async function conditions(lat, lon, place) {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return { ...hit.data, place: place || hit.data.place };

    if (inFlight.has(key)) {
      const data = await inFlight.get(key);
      return { ...data, place: place || data.place };
    }

    const work = (async () => {
      // past_days=1 (24h history) + forecast_days=3 (today + next 2 days) guarantees a full 48h forward window at any hour.
      const common = `latitude=${lat}&longitude=${lon}&timezone=auto&past_days=1&forecast_days=3`;
      const stationSignal = openaqKey ? AbortSignal.timeout(stationTimeoutMs) : undefined;
      const [aq, wx, stations] = await Promise.all([
        getJson(`${AQ_URL}?${common}&hourly=pm2_5,pm10,nitrogen_dioxide,us_aqi`, {}, undefined, AirSchema),
        getJson(`${WX_URL}?${common}&wind_speed_unit=ms&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,boundary_layer_height,relative_humidity_2m&daily=sunrise,sunset`, {}, undefined, WeatherSchema),
        fetchStations(lat, lon, stationSignal),
      ]);
      const data = normalize(aq, wx, place, stations);
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
      cache.set(key, { at: Date.now(), data });
      return data;
    })();

    inFlight.set(key, work);
    try {
      return await work;
    } finally {
      inFlight.delete(key);
    }
  }

  /** Open-Meteo matches names in the requested language only, so a Devanagari query must be searched in Hindi. */
  async function geocode(q) {
    const language = DEVANAGARI.test(q) ? 'hi' : 'en';
    const json = await getJson(`${GEO_URL}?name=${encodeURIComponent(q)}&count=6&language=${language}&format=json`, {}, undefined, GeocodeSchema);
    return (json.results ?? []).map((r) => ({
      name: r.name,
      region: [r.admin1, r.country].filter(Boolean).join(', '),
      lat: r.latitude,
      lon: r.longitude,
      countryCode: r.country_code,
    }));
  }

  const reverseCache = new Map();
  /** Coordinates -> short place name via OSM Nominatim (city-level, ~1 km rounding). Never throws. */
  async function reverse(lat, lon) {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    if (reverseCache.has(key)) return reverseCache.get(key);
    let out = { name: null, countryCode: '' };
    try {
      const json = await getJson(
        `${REVERSE_URL}?format=jsonv2&lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}&zoom=14&accept-language=en`,
        { 'user-agent': 'Kohra air-quality app (https://getkohra.vercel.app)' },
      );
      const a = json?.address ?? {};
      const city = a.city || a.town || a.village || a.municipality || a.county || a.state_district || a.state || '';
      const local = a.suburb || a.neighbourhood || a.city_district || a.quarter || '';
      const name = [local, city].filter(Boolean).filter((x, i, arr) => arr.indexOf(x) === i).join(', ');
      out = { name: cleanText(name, 60) || null, countryCode: String(a.country_code || '').toUpperCase().slice(0, 2) };
      if (reverseCache.size >= MAX_ENTRIES) reverseCache.delete(reverseCache.keys().next().value);
      reverseCache.set(key, out);
    } catch (err) {
      console.error('[reverse] lookup failed:', err.message);
    }
    return out;
  }

  return { conditions, geocode, reverse };
}

/** Joins the two hourly series on their shared local timestamps. */
export function normalize(aq, wx, place, stations = unavailableStations('not_configured')) {
  const wxIdx = new Map(wx.hourly.time.map((t, i) => [t, i]));
  const at = (arr, i) => (i == null || arr?.[i] == null ? null : arr[i]);
  const hours = aq.hourly.time.map((t, i) => {
    const j = wxIdx.get(t);
    return {
      t,
      pm25: at(aq.hourly.pm2_5, i),
      pm10: at(aq.hourly.pm10, i),
      no2: at(aq.hourly.nitrogen_dioxide, i),
      aqi: at(aq.hourly.us_aqi, i),
      temp: at(wx.hourly.temperature_2m, j),
      wind: at(wx.hourly.wind_speed_10m, j),
      windDir: at(wx.hourly.wind_direction_10m, j),
      blh: at(wx.hourly.boundary_layer_height, j),
      rh: at(wx.hourly.relative_humidity_2m, j),
    };
  });
  // daily[1] is today because past_days=1 puts yesterday first
  return {
    place: place || `${aq.latitude.toFixed(2)}, ${aq.longitude.toFixed(2)}`,
    lat: aq.latitude,
    lon: aq.longitude,
    timezone: aq.timezone,
    offsetSec: aq.utc_offset_seconds,
    sunrise: wx.daily?.sunrise?.[1] ?? null,
    sunset: wx.daily?.sunset?.[1] ?? null,
    hours,
    stations,
    fetchedAt: new Date().toISOString(),
    source: 'Open-Meteo / Copernicus CAMS (hourly API series; global CAMS ~40–45 km, 3-hourly native)',
  };
}
