// Automated WCAG 2.2 AA + keyboard/landmark audit against a deployed URL (default: production).
// Complements, but does not replace, the manual NVDA/Narrator pass in docs/SCREEN_READER_CHECKLIST.md.
import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';

const url = process.argv[2] || 'https://getkohra.vercel.app/';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const browser = await chromium.launch();
const report = { url, at: new Date().toISOString(), viewports: [] };
let failed = false;
for (const [name, viewport] of [['mobile', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 900 }]]) {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  const axe = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const tree = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    title: document.title,
    h1: [...document.querySelectorAll('h1')].map((h) => h.textContent.trim()),
    landmarks: [...document.querySelectorAll('main,nav,header,footer,[role=main],[role=navigation],[role=search]')].map((e) => e.getAttribute('role') || e.tagName.toLowerCase()),
    liveRegions: document.querySelectorAll('[aria-live]').length,
    unlabelledButtons: [...document.querySelectorAll('button')].filter((b) => !(b.textContent.trim() || b.getAttribute('aria-label') || b.getAttribute('aria-labelledby'))).length,
  }));
  const focus = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    focus.push(await page.evaluate(() => {
      const e = document.activeElement;
      const s = getComputedStyle(e);
      return { el: `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}`, name: (e.getAttribute('aria-label') || e.textContent || e.value || '').trim().slice(0, 40), visibleFocus: s.outlineStyle !== 'none' || s.boxShadow !== 'none' };
    }));
  }
  const v = { name, violations: axe.violations.map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.length })), passes: axe.passes.length, incomplete: axe.incomplete.map((x) => x.id), tree, focus };
  if (v.violations.length || tree.unlabelledButtons || focus.some((f) => f.el !== 'body' && !f.visibleFocus)) failed = true;
  report.viewports.push(v);
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify(report, null, 2));
process.exitCode = failed ? 1 : 0;
