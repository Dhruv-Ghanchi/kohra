// End-to-end browser & WCAG 2.0/2.1/2.2 A/AA accessibility verification using Playwright + AxeBuilder.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';
import { createApp } from '../server/app.js';
import { stubFetch, upstream } from './helpers.js';

const start = Date.now() - 30 * 3600e3;
const data = upstream({ start: start - (start % 3600e3), offsetSec: 19800, hours: 96 });
const baseFetch = stubFetch(data, () => ({
  // Deliberately fail numeric grounding on /api/plan to verify Q&A stays unlocked and no duplicate banner appears
  candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: 'Invented 999 µg/m³.', steps: [{ factId: 'outdoor_window', when: 'Now', category: 'outdoor', action: 'Walk', impact: '999' }] }) }] } }],
}));
const recentReading = new Date(Date.now() - 3600e3).toISOString();
const fetchWithStation = async (url, options) => {
  const u = String(url);
  if (u.includes('api.openaq.org/v3/locations?')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        results: [
          { id: 501, name: 'Test-only monitor A', distance: 2400, datetimeLast: { utc: recentReading }, coordinates: { latitude: 28.66, longitude: 77.14 }, sensors: [{ id: 601, parameter: { id: 2, name: 'pm25' } }] },
          { id: 502, name: 'Test-only monitor B', distance: 3800, datetimeLast: { utc: recentReading }, coordinates: { latitude: 28.60, longitude: 77.24 }, sensors: [{ id: 602, parameter: { id: 2, name: 'pm25' } }] },
        ],
      }),
    };
  }
  if (u.includes('api.openaq.org/v3/locations/501/latest')) {
    return { ok: true, status: 200, json: async () => ({ results: [{ sensorsId: 601, value: 42, datetime: { utc: recentReading } }] }) };
  }
  if (u.includes('api.openaq.org/v3/locations/502/latest')) {
    return { ok: true, status: 200, json: async () => ({ results: [{ sensorsId: 602, value: 68, datetime: { utc: recentReading } }] }) };
  }
  return baseFetch(url, options);
};
const srv = createServer(createApp({ env: { OPENAQ_API_KEY: 'test-only', GEMINI_API_KEY: 'test-only' }, fetchImpl: fetchWithStation }));
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const browser = await chromium.launch();
const consoleErrors = [];
const pageErrors = [];
const mapModuleRequests = [];
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

try {
  // reducedMotion stops axe from sampling colour transitions mid-fade (a 0.15s pill fade flaked once).
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    window.__vitals = { fcp: null, lcp: null, cls: 0 };
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') window.__vitals.fcp = Math.round(e.startTime);
    }).observe({ type: 'paint', buffered: true });
    new PerformanceObserver((l) => {
      const entries = l.getEntries();
      if (entries.length) window.__vitals.lcp = Math.round(entries[entries.length - 1].startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (!e.hadRecentInput) window.__vitals.cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  page.on('request', (request) => {
    if (request.url().includes('/vendor/maplibre/maplibre-gl.mjs')) mapModuleRequests.push(request.url());
  });
  await page.route('https://tiles.openfreemap.org/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ version: 8, sources: {}, layers: [] }),
  }));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(base, { waitUntil: 'load' });

  // Keyboard search flow: type Delhi, ArrowDown, Enter
  const q = page.locator('#q');
  await q.focus();
  await q.fill('Delhi');
  await page.locator('#results li[id="opt-0"]').waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('#sections').waitFor({ state: 'visible' });
  await page.locator('#station-status').waitFor({ state: 'visible' });
  assert.match(await page.locator('#station-status').textContent(), /Nearby OpenAQ readings/i);
  assert.match(await page.locator('#community-pulse').textContent(), /2 active monitors/);
  assert.match(await page.locator('#community-pulse').textContent(), /55 µg\/m³ median/);
  assert.equal(mapModuleRequests.length, 0, 'map code is not loaded before the map is needed');

  // Run WCAG 2.0/2.1/2.2 Axe BEFORE entering commute km AND with hourly table expanded
  await page.locator('.data-table summary').click();
  assert.equal(await page.locator('#hour-table tbody tr').count(), 24, '24h table expanded');
  const axeEmptyKm = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  assert.deepEqual(axeEmptyKm.violations, [], `Axe empty-km violations: ${JSON.stringify(axeEmptyKm.violations)}`);
  await page.locator('.data-table summary').click();

  // Verify 3-beat hero strip + US AQI + freshness
  const beatsCount = await page.locator('#beats .beat').count();
  assert.equal(beatsCount, 3, '3-beat hero strip rendered');
  assert.match(await page.locator('#beat-now').textContent(), /US AQI/);
  assert.match(await page.locator('#model-freshness').textContent(), /Open-Meteo CAMS/);

  // Chart metric switches + 48h toggle + roving tabindex bar scrubbing
  await page.locator('#met-lid').click();
  assert.match(await page.locator('#chart-legend').textContent(), /Air layer height/);
  await page.locator('#win-48').click();
  assert.equal(await page.locator('#h-day').textContent(), 'The next 48 hours');
  assert.equal(await page.locator('#hour-table tbody tr').count(), 48, '48h toggle shows full 48 forecast hours');
  await page.locator('#met-pm25').click();
  assert.equal(await page.locator('#chart rect[tabindex="0"]').count(), 1, 'roving tabindex exposes exactly 1 bar in Tab order');
  await page.locator('#chart rect[tabindex="0"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.match(await page.locator('#hour-readout').textContent(), /PM2\.5/);
  assert.equal(await page.locator('#chart rect[aria-pressed="true"]').count(), 1, 'exactly one hour is announced as selected');
  assert.equal(await page.locator('#chart rect[aria-pressed="true"]').getAttribute('tabindex'), '0', 'the selected hour is the focusable one');
  await page.keyboard.press('End');
  const bars = page.locator('#chart rect[role="button"]');
  assert.equal(await bars.last().evaluate((el) => el === document.activeElement), true, 'End jumps to the last hour');
  assert.equal(await bars.last().getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Home');
  assert.equal(await bars.first().getAttribute('aria-pressed'), 'true', 'Home jumps to the first hour');

  // Household profile + grounding-failure plan fallback MUST keep Q&A enabled and avoid duplicate banners
  await page.locator('label.pill:has-text("Children")').click();
  await page.locator('#profile select[name="heating"]').selectOption('coal');
  await page.locator('#plan-btn').click();
  await page.waitForFunction(() => !document.querySelector('#plan-btn').disabled);
  assert.equal(await page.locator('#ask-btn').isDisabled(), false, 'plan fallback must not disable Q&A');
  const planIntroCount = await page.locator('#plan-out > p').count();
  assert.equal(planIntroCount, 1, 'only one fallback banner rendered');

  // Community RWA/School switcher + Hindi toggle + Indoor + Travel
  await page.locator('#comm-school').click();
  assert.match(await page.locator('#comm-bulletin').textContent(), /School air advisory/);
  await page.locator('#checkin-summary').click();
  await page.locator('#checkin-form').scrollIntoViewIfNeeded();
  assert.equal(await page.locator('#checkin-create').isDisabled(), true, 'check-in creation requires explicit consent');
  await page.locator('#checkin-consent').check();
  await page.locator('#checkin-condition').selectOption('haze');
  await page.locator('#checkin-create').click();
  const checkinLink = await page.locator('#checkin-link').inputValue();
  const parsedCheckinLink = new URL(checkinLink);
  assert.ok(parsedCheckinLink.hash.startsWith('#community-checkin='));
  assert.equal(parsedCheckinLink.searchParams.has('lat'), false);
  assert.equal(parsedCheckinLink.searchParams.has('lon'), false);
  assert.equal(await page.locator('#checkin-feed li').count(), 1);
  assert.match(await page.locator('#checkin-feed').textContent(), /not verified/i);

  const importerContext = await browser.newContext();
  const importer = await importerContext.newPage();
  const importedRequests = [];
  importer.on('request', (request) => importedRequests.push(request.url()));
  await importer.goto(checkinLink, { waitUntil: 'load' });
  await importer.locator('#checkin-import').waitFor({ state: 'visible' });
  assert.match(await importer.locator('#checkin-import-copy').textContent(), /Delhi/);
  await importer.locator('#checkin-import-save').click();
  assert.equal(await importer.locator('#checkin-feed li').count(), 1, 'recipient explicitly saves the shared report locally');
  assert.equal(new URL(importer.url()).hash, '', 'the imported payload is removed from the address after saving');
  assert.equal(importedRequests.some((url) => url.includes('community-checkin=')), false, 'URL fragments are never sent in HTTP requests');
  await importerContext.close();
  await page.locator('#checkin-clear').click();
  assert.equal(await page.locator('#checkin-feed li').count(), 0, 'creator can clear local check-ins');

  await page.locator('#lang-toggle').click();
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'hi');
  await page.locator('#lang-toggle').click();
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');

  await page.locator('label.pill:has-text("Mosquito coil")').click();
  assert.ok((await page.locator('#indoor-out .fill-in').count()) >= 1, 'indoor smoke stacked segment rendered');
  await page.locator('#travel input[name="km"]').fill('8');
  assert.match(await page.locator('#travel-out').textContent(), /kg/);

  // Pin city + Share panel
  await page.locator('#pin-city').click();
  assert.equal(await page.locator('#pin-city').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#saved-places .saved-chip').count(), 1);
  await page.locator('#share').click();
  await page.locator('#share-panel').waitFor({ state: 'visible' });
  assert.match(await page.locator('#share-raw').inputValue(), /Open-Meteo/);
  const axeShareOpen = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  assert.deepEqual(axeShareOpen.violations, [], `Axe share-panel violations: ${JSON.stringify(axeShareOpen.violations)}`);
  await page.locator('#share-close').click();
  await page.locator('#share-panel').waitFor({ state: 'hidden' });

  await page.locator('#map').scrollIntoViewIfNeeded();
  await page.locator('#maplibre-styles').waitFor({ state: 'attached' });
  assert.ok(mapModuleRequests.length > 0, 'map code loads when its section is brought into view');
  const stationMarker = page.locator('#map button.map-pin').first();
  await stationMarker.waitFor({ state: 'visible' });
  assert.match(await stationMarker.getAttribute('aria-label'), /Test-only monitor/);
  await stationMarker.focus();
  assert.equal(await stationMarker.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press('Enter');
  await page.locator('.maplibregl-popup').waitFor({ state: 'visible' });
  // Full-page Axe scan while populated map + popup + fallback error banner are all rendered
  const axePopulatedMap = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  assert.deepEqual(axePopulatedMap.violations, [], `Axe populated-map violations: ${JSON.stringify(axePopulatedMap.violations)}`);
  await page.keyboard.press('Escape');

  for (const [w, h] of [[320, 568], [375, 812], [768, 1024], [1366, 800]]) {
    await page.setViewportSize({ width: w, height: h });
    const metrics = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      heroH: document.querySelector('.hero').getBoundingClientRect().height,
    }));
    assert.ok(metrics.scrollW <= metrics.innerW, `no horizontal overflow at ${w}px (${metrics.scrollW} <= ${metrics.innerW})`);
    // 580 px at 320 px wide: the hero carries the plain-language advice, the cigarette line, three readable
    // cards (owner test 2026-11-30 found the old 0.68rem text too cramped), a pinned-city chip and a status line.
    if (w === 320) assert.ok(metrics.heroH < 580, `mobile hero compact (${metrics.heroH} < 580)`);
  }

  await page.setViewportSize({ width: 1366, height: 800 });
  const vitals = await page.evaluate(() => ({ ...window.__vitals, cls: Math.round(window.__vitals.cls * 1000) / 1000 }));
  assert.ok((vitals.lcp ?? 0) <= 2500, `LCP within 2.5s budget (${vitals.lcp}ms)`);
  assert.ok(vitals.cls <= 0.1, `CLS within 0.1 budget (${vitals.cls})`);

  const axeDesktop = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  assert.deepEqual(axeDesktop.violations, [], `Axe desktop violations: ${JSON.stringify(axeDesktop.violations)}`);

  await page.setViewportSize({ width: 320, height: 568 });
  const axeMobile = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  assert.deepEqual(axeMobile.violations, [], `Axe mobile violations: ${JSON.stringify(axeMobile.violations)}`);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload({ waitUntil: 'load' });
  assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join('; ')}`);
  console.log('E2E_PASS:', JSON.stringify({ viewports: [320, 375, 768, 1366], vitals, axeEmptyKmViolations: 0, axeDesktopViolations: 0, axeMobileViolations: 0, consoleErrors: 0 }));
} finally {
  await browser.close();
  srv.close();
  srv.closeAllConnections?.();
}
