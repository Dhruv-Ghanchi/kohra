import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { VENDOR } from '../server/http.js';

const MODULES = fileURLToPath(new URL('../node_modules/', import.meta.url));

test('every vendor route points at an installed file', () => {
  for (const [route, rel] of VENDOR) {
    assert.ok(existsSync(MODULES + rel), `${route} -> missing ${rel}`);
  }
});

test('font routes serve the subset and weight their public name promises', () => {
  for (const [route, rel] of VENDOR) {
    const m = route.match(/^\/vendor\/fonts\/([a-z]+)(-ext)?-(\d{3})\.woff2$/);
    if (!m) continue;
    const [, family, ext, weight] = m;
    const subset = ext ? 'latin-ext' : 'latin';
    assert.match(rel, new RegExp(`${family}[a-z-]*-${subset}-${weight}-normal\\.woff2$`), `${route} -> ${rel}`);
  }
});
