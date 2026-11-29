// Live data from Open-Meteo (CAMS air quality + weather). No API key needed.
const AQ_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const WX_URL = 'https://api.open-meteo.com/v1/forecast';
const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const TTL_MS = 10 * 60 * 1000; // CAMS updates hourly; 10 min cache is plenty
const MAX_ENTRIES = 300;

export function createDataSource(fetchImpl = fetch) {
  const cache = new Map();

  async function getJson(url) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Upstream ${new URL(url).host} returned ${res.status}`);
    return res.json();
  }

  async function conditions(lat, lon, place) {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return { ...hit.data, place: place || hit.data.place };

    const common = `latitude=${lat}&longitude=${lon}&timezone=auto&past_days=1&forecast_days=2`;
    const [aq, wx] = await Promise.all([
      getJson(`${AQ_URL}?${common}&hourly=pm2_5,pm10,nitrogen_dioxide,us_aqi`),
      getJson(`${WX_URL}?${common}&wind_speed_unit=ms&hourly=temperature_2m,wind_speed_10m,boundary_layer_height,relative_humidity_2m&daily=sunrise,sunset`),
    ]);
    const data = normalize(aq, wx, place);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), data });
    return data;
  }

  async function geocode(q) {
    const json = await getJson(`${GEO_URL}?name=${encodeURIComponent(q)}&count=6&language=en&format=json`);
    return (json.results ?? []).map((r) => ({
      name: r.name,
      region: [r.admin1, r.country].filter(Boolean).join(', '),
      lat: r.latitude,
      lon: r.longitude,
    }));
  }

  return { conditions, geocode };
}

/** Joins the two hourly series on their shared local timestamps. */
export function normalize(aq, wx, place) {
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
    fetchedAt: new Date().toISOString(),
    source: 'Open-Meteo (Copernicus CAMS air quality, weather models)',
  };
}
