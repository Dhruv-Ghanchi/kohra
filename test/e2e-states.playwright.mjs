// Browser checks for states the main E2E does not reach: first load, network failure and recovery,
// AI unavailable, the shared city feed, focus placement/return, 200%/400% zoom reflow and
// WCAG 1.4.12 text spacing. Every state gets a WCAG 2.x A/AA axe scan.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';
import { createApp } from '../server/app.js';
import { stubFetch, upstream } from './helpers.js';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const start = Date.now() - 30 * 3600e3;
const data = upstream({ start: start - (start % 3600e3), offsetSec: 19800, hours: 96 });
const fetchImpl = stubFetch(data, () => ({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }));

async function listen(env) {
  const srv = createServer(createApp({ env, fetchImpl }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}

async function axe(page, label) {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  assert.deepEqual(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), [], `axe (${label})`);
}

async function searchDelhi(page) {
  await page.locator('#q').focus();
  await page.locator('#q').fill('Delhi');
  await page.locator('#results li[id="opt-0"]').waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
}

const noHorizontalOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** Controls whose text is cut off (content taller/wider than a clipping box). */
const clippedControls = (page) => page.evaluate(() => [...document.querySelectorAll('button, label, .pill, summary, select, h1, h2, h3, h4')]
  .filter((el) => el.offsetParent !== null && !el.closest('.sr')) // .sr = visually hidden on purpose
  .filter((el) => {
    const cs = getComputedStyle(el);
    const clips = /hidden|clip/.test(cs.overflowX + cs.overflowY);
    return clips && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
  })
  .map((el) => el.id || el.className || el.tagName));

const TEXT_SPACING = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

const full = await listen({ GEMINI_API_KEY: 'test-only', COMMUNITY_FEED: 'on' });
const rulesOnly = await listen({});
const browser = await chromium.launch();
const results = {};

try {
  /* ---------- first load / empty state ---------- */
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(full.base, { waitUntil: 'load' });
    assert.equal(await page.locator('#sections').isHidden(), true, 'nothing rendered before a place is chosen');
    await axe(page, 'first load');
    await page.setViewportSize({ width: 320, height: 568 });
    await axe(page, 'first load 320px');
    results.firstLoad = 'ok';
    await ctx.close();
  }

  /* ---------- network error: message, focus kept, recovery ---------- */
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(full.base, { waitUntil: 'load' });
    await page.route('**/api/conditions**', (route) => route.abort('internetdisconnected'));
    await searchDelhi(page);
    await page.waitForFunction(() => /could not reach/i.test(document.querySelector('#status').textContent));
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'q', 'focus stays in the search box after a failed load');
    assert.equal(await page.locator('#status').getAttribute('role'), 'status', 'error is announced via a live region');
    await axe(page, 'network error');
    await page.unroute('**/api/conditions**');
    await searchDelhi(page);
    await page.locator('#sections').waitFor({ state: 'visible' });
    assert.equal((await page.locator('#status').textContent()).trim(), '', 'error clears after recovery');
    results.networkError = 'ok';
    await ctx.close();
  }

  /* ---------- AI unavailable (rules-only server) ---------- */
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(rulesOnly.base, { waitUntil: 'load' });
    await searchDelhi(page);
    await page.locator('#sections').waitFor({ state: 'visible' });
    await page.locator('#ask-status').waitFor({ state: 'visible' });
    assert.match(await page.locator('#ask-status').textContent(), /No GenAI provider|rules-only|unavailable/i);
    assert.equal(await page.locator('#plan-btn').isHidden(), true, 'AI plan button hidden when AI is unavailable');
    assert.equal(await page.locator('#question').isDisabled(), await page.locator('#ask-btn').isDisabled(), 'question and Ask button agree');
    assert.ok((await page.locator('#plan-out').textContent()).trim().length > 0, 'rules-based plan still shown');
    await axe(page, 'AI unavailable');
    results.aiUnavailable = 'ok';
    await ctx.close();
  }

  /* ---------- shared city feed + focus ---------- */
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
    const page = await ctx.newPage();
    const posted = [];
    page.on('request', (req) => { if (req.method() === 'POST' && req.url().includes('/api/community/')) posted.push({ url: req.url(), body: req.postDataJSON() }); });
    await page.goto(full.base, { waitUntil: 'load' });
    await searchDelhi(page);
    await page.locator('#sections').waitFor({ state: 'visible' });
    await page.locator('#cityfeed').scrollIntoViewIfNeeded();
    assert.match(await page.locator('#cityfeed-city').textContent(), /Delhi/);
    await page.locator('#cityfeed-empty').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#cityfeed-submit').isDisabled(), true, 'posting requires explicit consent');
    await axe(page, 'city feed empty');

    await page.locator('#cityfeed-condition').selectOption('smoke');
    await page.locator('#cityfeed-consent').check();
    await page.locator('#cityfeed-submit').click();
    await page.locator('#cityfeed-list li').first().waitFor({ state: 'visible' });
    assert.match(await page.locator('#cityfeed-status').textContent(), /Posted/);
    assert.match(await page.locator('#cityfeed-list').textContent(), /Visible smoke/);
    assert.match(await page.locator('#cityfeed-list').textContent(), /not verified/i);
    assert.equal(await page.locator('#cityfeed-consent').isChecked(), false, 'consent is per post');
    const sent = posted.find((p) => p.url.endsWith('/api/community/checkins'));
    assert.deepEqual(Object.keys(sent.body).sort(), ['city', 'condition', 'consent'], 'only city, condition and consent are sent');
    assert.doesNotMatch(JSON.stringify(sent.body), /\d/, 'no coordinates or numbers in the post');
    for (const sensorBlock of ['#station-status', '#community-pulse', '#beats']) {
      assert.doesNotMatch(await page.locator(sensorBlock).textContent(), /smoke|resident/i, `${sensorBlock} stays sensor-only`);
    }
    await axe(page, 'city feed with item');

    // Another resident sees it; the feed is per city.
    const other = await ctx.newPage();
    await other.goto(full.base, { waitUntil: 'load' });
    await searchDelhi(other);
    await other.locator('#cityfeed-list li').first().waitFor({ state: 'visible' });
    await other.close();

    // Reporting: the row re-renders, so focus must land on the announced status, not <body>.
    await page.locator('.cityfeed-report').first().focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Thanks/.test(document.querySelector('#cityfeed-status').textContent));
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cityfeed-status', 'focus moves to status after reporting');

    // Focus return: closing the share panel returns focus to its trigger.
    await page.locator('#share').click();
    await page.locator('#share-panel').waitFor({ state: 'visible' });
    await page.locator('#share-close').focus();
    await page.keyboard.press('Enter');
    await page.locator('#share-panel').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'share', 'focus returns to Share after closing the panel');

    // Hindi labels apply to the feed too.
    await page.locator('#lang-toggle').click();
    assert.match(await page.locator('#cityfeed-title').textContent(), /आपके शहर में/);
    await page.locator('#lang-toggle').click();
    results.cityFeed = 'ok';
    results.focus = 'ok';

    /* ---------- zoom reflow (WCAG 1.4.10) + text spacing (WCAG 1.4.12) ---------- */
    // 1280×1024 at 200% ≈ 640×512 CSS px; at 400% ≈ 320×256 CSS px.
    for (const [label, w, hgt] of [['200%', 640, 512], ['400%', 320, 256]]) {
      await page.setViewportSize({ width: w, height: hgt });
      assert.ok(await noHorizontalOverflow(page), `no horizontal scroll at ${label} zoom`);
      const box = await page.locator('#cityfeed-submit').boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= w + 1, `city feed button fits at ${label}`);
    }
    // The app's CSP blocks inline <style>; a constructable stylesheet (CSSOM) mimics a user stylesheet.
    await page.evaluate((css) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }, TEXT_SPACING);
    for (const w of [1366, 320]) {
      await page.setViewportSize({ width: w, height: 800 });
      assert.ok(await noHorizontalOverflow(page), `no horizontal scroll with text spacing at ${w}px`);
      assert.deepEqual(await clippedControls(page), [], `no clipped controls with text spacing at ${w}px`);
    }
    results.zoom = '200%/400% ok';
    results.textSpacing = 'ok';
    await ctx.close();
  }

  console.log('E2E_STATES_PASS:', JSON.stringify(results));
} finally {
  await browser.close();
  for (const s of [full.srv, rulesOnly.srv]) { s.close(); s.closeAllConnections?.(); }
}
