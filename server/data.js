// Live data from Open-Meteo (CAMS air quality + weather). No API key needed.
// Optional OpenAQ v3 ground-station enrichment when OPENAQ_API_KEY is set.
const AQ_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const WX_URL = 'https://api.open-meteo.com/v1/forecast';
const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const OPENAQ_URL = 'https://api.openaq.org/v3/locations';
const TTL_MS = 10 * 60 * 1000; // CAMS updates hourly; 10 min cache is plenty
const MAX_ENTRIES = 300;
const STALE_CUTOFF_MS = 24 * 3600_000;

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

export function createDataSource(fetchImpl = fetch, { openaqKey = '' } = {}) {
  const cache = new Map();
  const inFlight = new Map();

  async function getJson(url, headers = {}) {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const error = new Error(`Upstream ${new URL(url).host} returned ${res.status}`);
      error.status = res.status;
      throw error;
    }
    return res.json();
  }

  async function fetchStations(lat, lon) {
    if (!openaqKey) return unavailableStations('not_configured');
    try {
      const hdrs = { 'x-api-key': openaqKey };
      const cutoffMs = Date.now() - STALE_CUTOFF_MS;
      const json = await getJson(
        `${OPENAQ_URL}?coordinates=${lat},${lon}&radius=15000&parameters_id=2&limit=25`,
        hdrs,
      );
      const results = json.results ?? [];
      const candidates = [];
      let staleCount = 0;
      for (const loc of results) {
        const pmSensor = (loc.sensors ?? []).find((s) => s.parameter?.id === 2 || s.parameter?.name === 'pm25');
        const coords = loc.coordinates;
        if (!pmSensor || !coords) continue;
        const lastMs = Date.parse(loc.datetimeLast?.utc ?? '');
        if (!Number.isFinite(lastMs) || lastMs < cutoffMs) {
          staleCount += 1;
          continue;
        }
        candidates.push({ loc, pmSensor });
      }
      candidates.sort((a, b) => (a.loc.distance ?? 1e9) - (b.loc.distance ?? 1e9));

      if (!results.length) {
        return {
          available: true,
          reason: 'no_stations',
          coverage: 'no_stations',
          partial: false,
          totalFound: 0,
          staleCount: 0,
          items: [],
        };
      }

      if (!candidates.length) {
        return {
          available: true,
          reason: 'no_recent_readings',
          coverage: 'stale_only',
          partial: false,
          totalFound: results.length,
          staleCount,
          items: [],
        };
      }

      let partial = false;
      const sliced = candidates.slice(0, 6);
      const items = await Promise.all(sliced.map(async ({ loc, pmSensor }) => {
        try {
          const latest = await getJson(`${OPENAQ_URL}/${loc.id}/latest`, hdrs);
          const hit = (latest.results ?? []).find((r) => r.sensorsId === pmSensor.id);
          const readingMs = Date.parse(hit?.datetime?.utc ?? '');
          if (!hit || typeof hit.value !== 'number' || hit.value < 0 || !Number.isFinite(readingMs) || readingMs < cutoffMs) {
            if (hit) staleCount += 1;
            return null;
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
        } catch {
          partial = true;
          return null;
        }
      }));
      const currentItems = items.filter(Boolean);
      const coverage = !currentItems.length
        ? (partial ? 'error' : 'stale_only')
        : (partial || staleCount > 0 ? 'partial' : 'live');
      return {
        available: true,
        reason: currentItems.length ? 'ok' : 'no_recent_readings',
        coverage,
        partial,
        totalFound: results.length,
        staleCount,
        items: currentItems,
      };
    } catch (error) {
      return unavailableStations(Number.isInteger(error?.status) ? `http_${error.status}` : 'unreachable');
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
      const [aq, wx, stations] = await Promise.all([
        getJson(`${AQ_URL}?${common}&hourly=pm2_5,pm10,nitrogen_dioxide,us_aqi`),
        getJson(`${WX_URL}?${common}&wind_speed_unit=ms&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,boundary_layer_height,relative_humidity_2m&daily=sunrise,sunset`),
        fetchStations(lat, lon),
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

  async function geocode(q) {
    const json = await getJson(`${GEO_URL}?name=${encodeURIComponent(q)}&count=6&language=en&format=json`);
    return (json.results ?? []).map((r) => ({
      name: r.name,
      region: [r.admin1, r.country].filter(Boolean).join(', '),
      lat: r.latitude,
      lon: r.longitude,
      countryCode: r.country_code,
    }));
  }

  return { conditions, geocode };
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
