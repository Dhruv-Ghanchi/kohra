// Station-coverage outcomes and upstream schema guards in server/data.js, driven through createDataSource.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDataSource } from '../server/data.js';
import { stubFetch, upstream } from './helpers.js';

const start = Date.now() - 30 * 3600e3;
const data = upstream({ start: start - (start % 3600e3), offsetSec: 19800, hours: 96 });
const recent = () => new Date(Date.now() - 3600e3).toISOString();
const OLD = '2018-02-22T04:00:00Z';

const location = (id, { distance = id * 1000, last = recent(), sensorId = id + 100 } = {}) => ({
  id, name: `Station ${id}`, distance, datetimeLast: { utc: last },
  coordinates: { latitude: 28.6, longitude: 77.2 }, sensors: [{ id: sensorId, parameter: { id: 2, name: 'pm25' } }],
});
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

/** OpenAQ stub: `locations` for the list call, `latest(id)` for each station's reading. */
function openaq(locations, latest) {
  const base = stubFetch(data);
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    if (!u.includes('api.openaq.org')) return base(url, opts);
    calls.push(u);
    const m = u.match(/locations\/(\d+)\/latest/);
    return m ? latest(Number(m[1])) : json({ results: locations });
  };
  return { fetchImpl, calls };
}

const reading = (id, value = 40, utc = recent()) => json({ results: [{ sensorsId: id + 100, value, datetime: { utc } }] });

async function stationsFor(locations, latest = (id) => reading(id)) {
  const { fetchImpl, calls } = openaq(locations, latest);
  const ds = createDataSource(fetchImpl, { openaqKey: 'k', stationTimeoutMs: 2000 });
  const { stations } = await ds.conditions(28.6, 77.2, 'Delhi');
  return { stations, calls };
}

test('station coverage outcomes', async (t) => {
  const cases = [
    {
      name: 'no monitors nearby',
      locations: [],
      expect: { available: true, reason: 'no_stations', coverage: 'no_stations', totalFound: 0, staleCount: 0, items: 0, partial: false },
    },
    {
      name: 'every monitor is stale',
      locations: [location(1, { last: OLD }), location(2, { last: OLD })],
      expect: { available: true, reason: 'no_recent_readings', coverage: 'stale_only', totalFound: 2, staleCount: 2, items: 0, partial: false },
    },
    {
      name: 'fresh list but every /latest request fails',
      locations: [location(1), location(2)],
      latest: () => json({}, 503),
      expect: { available: true, reason: 'no_recent_readings', coverage: 'error', totalFound: 2, staleCount: 0, items: 0, partial: true },
    },
    {
      name: 'list says fresh but the latest reading is old',
      locations: [location(1), location(2)],
      latest: (id) => reading(id, 40, id === 1 ? OLD : recent()),
      expect: { available: true, reason: 'ok', coverage: 'partial', totalFound: 2, staleCount: 1, items: 1, partial: false },
    },
    {
      name: 'negative readings are dropped as invalid',
      locations: [location(1)],
      latest: (id) => reading(id, -5),
      expect: { available: true, reason: 'no_recent_readings', coverage: 'stale_only', totalFound: 1, staleCount: 1, items: 0, partial: false },
    },
    {
      name: 'all monitors live',
      locations: [location(1), location(2)],
      expect: { available: true, reason: 'ok', coverage: 'live', totalFound: 2, staleCount: 0, items: 2, partial: false },
    },
  ];
  for (const c of cases) {
    await t.test(c.name, async () => {
      const { stations } = await stationsFor(c.locations, c.latest);
      const { items, ...rest } = stations;
      assert.deepEqual({ ...rest, items: items.length }, c.expect);
    });
  }
});

test('stations are read nearest first, at most six, and unknown distances go last', async () => {
  const locations = [
    location(1, { distance: 9000 }), location(2, { distance: null }), location(3, { distance: 1000 }),
    location(4, { distance: 4000 }), location(5, { distance: 2000 }), location(6, { distance: 7000 }),
    location(7, { distance: 3000 }), location(8, { distance: 8000 }),
  ];
  const { stations, calls } = await stationsFor(locations);
  assert.deepEqual(stations.items.map((s) => s.id), [3, 5, 7, 4, 6, 8]);
  assert.equal(calls.filter((u) => u.includes('/latest')).length, 6, 'only the six nearest are queried');
  assert.deepEqual(stations.items.map((s) => s.distanceKm), [1, 2, 3, 4, 7, 8]);
});

test('a station without a name or distance still renders with safe defaults', async () => {
  const loc = { ...location(1, { distance: null }), name: '' };
  const { stations } = await stationsFor([loc]);
  assert.equal(stations.items[0].name, 'Monitoring station');
  assert.equal(stations.items[0].distanceKm, null);
});

test('an OpenAQ answer that fails the schema is reported as invalid_response', async () => {
  const { stations } = await stationsFor('not-an-array');
  assert.equal(stations.available, false);
  assert.equal(stations.reason, 'invalid_response');
  assert.equal(stations.coverage, 'error');
});

test('a Hindi (Devanagari) place search asks the geocoder in Hindi; Latin searches stay English', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(new URL(String(url)));
    return json({ results: [{ name: 'दिल्ली', admin1: 'दिल्ली', country: 'भारत', country_code: 'IN', latitude: 28.65, longitude: 77.23 }] });
  };
  const ds = createDataSource(fetchImpl);
  const [hit] = await ds.geocode('दिल्ली');
  assert.deepEqual(hit, { name: 'दिल्ली', region: 'दिल्ली, भारत', lat: 28.65, lon: 77.23, countryCode: 'IN' });
  await ds.geocode('Delhi');
  assert.deepEqual(urls.map((u) => [u.searchParams.get('name'), u.searchParams.get('language')]), [['दिल्ली', 'hi'], ['Delhi', 'en']]);
});

test('hourly series whose arrays do not line up with time are rejected, not silently misaligned', async () => {
  const broken = structuredClone(data);
  broken.aq.hourly.pm2_5 = broken.aq.hourly.pm2_5.slice(1);
  const base = stubFetch(broken);
  const ds = createDataSource(base);
  await assert.rejects(ds.conditions(28.6, 77.2, 'Delhi'), (err) => {
    assert.equal(err.code, 'UPSTREAM_SCHEMA_INVALID');
    return true;
  });
});
