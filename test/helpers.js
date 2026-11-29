// Builds Open-Meteo-shaped responses for offline tests. Test-only; the app never uses these.
export function upstream({ start = Date.UTC(2026, 10, 28, 0), hours = 72, offsetSec = 19800, pm = (i) => 80 + 60 * Math.cos((i * Math.PI) / 12) } = {}) {
  const time = Array.from({ length: hours }, (_, i) => new Date(start + i * 3600e3).toISOString().slice(0, 16));
  const aq = {
    latitude: 28.625, longitude: 77.25, timezone: 'Asia/Kolkata', utc_offset_seconds: offsetSec,
    hourly: { time, pm2_5: time.map((_, i) => pm(i)), pm10: time.map((_, i) => pm(i) * 1.6), nitrogen_dioxide: time.map(() => 40), us_aqi: time.map((_, i) => Math.round(pm(i) * 1.5)) },
  };
  const wx = {
    hourly: {
      time,
      temperature_2m: time.map(() => 14),
      wind_speed_10m: time.map((t) => (Number(t.slice(11, 13)) < 7 ? 1 : 3)),
      wind_direction_10m: time.map(() => 310),
      boundary_layer_height: time.map((t) => (Number(t.slice(11, 13)) < 7 ? 150 : 900)),
      relative_humidity_2m: time.map(() => 70),
    },
    daily: { sunrise: ['2026-11-28T06:55', '2026-11-29T06:56', '2026-11-30T06:57'], sunset: ['2026-11-28T17:28', '2026-11-29T17:28', '2026-11-30T17:28'] },
  };
  return { aq, wx };
}

export function stubFetch({ aq, wx }, gemini) {
  const calls = [];
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const fn = async (url, opts) => {
    calls.push({ url: String(url), opts });
    const u = String(url);
    if (u.includes('air-quality-api')) return json(aq);
    if (u.includes('api.open-meteo.com/v1/forecast')) return json(wx);
    if (u.includes('nominatim.openstreetmap.org/reverse')) return json({ address: { suburb: 'Lajpat Nagar', city: 'New Delhi', country_code: 'in' } });
    if (u.includes('geocoding-api')) return json({ results: [{ name: 'Delhi', admin1: 'Delhi', country: 'India', country_code: 'IN', latitude: 28.65, longitude: 77.23 }] });
    if (u.includes('generativelanguage')) return gemini ? json(gemini(JSON.parse(opts.body))) : json({}, 500);
    if (u.includes('api.groq.com/openai/v1/chat/completions')) {
      if (!gemini) return json({}, 500);
      const result = gemini(JSON.parse(opts.body));
      const content = result.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
      return json({ choices: [{ message: { content } }] });
    }
    return json({}, 404);
  };
  fn.calls = calls;
  return fn;
}
