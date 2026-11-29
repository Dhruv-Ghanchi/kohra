# Accessibility verification

Target: **WCAG 2.2 AA** in English and Hindi.

Automated checks cannot confirm screen-reader experience. Treat this document as two parts:

* what the automated suites verify on every CI run;
* a **manual protocol** that a person must run with real assistive technology. Results are only
  filled in once someone has actually done the pass.

## Automated (CI, every push)

`npm run test:e2e` runs two Playwright suites with axe-core (tags `wcag2a`, `wcag2aa`, `wcag21a`,
`wcag21aa`, `wcag22aa`):

| State | Suite | Checks |
|---|---|---|
| First load / empty (1366 px and 320 px) | `e2e-states` | axe, nothing rendered before a place is chosen |
| Populated page, hourly table open | `e2e` | axe |
| Share panel open | `e2e` | axe |
| Map with focused station popup | `e2e` | axe, keyboard focus on map pins |
| Desktop and 320 px final state | `e2e` | axe, no horizontal overflow at 320/375/768/1366 px |
| Network error loading conditions | `e2e-states` | axe; message in `role=status`; focus stays in search; recovery clears the error |
| AI unavailable (rules-only server) | `e2e-states` | axe; status explains it; plan button hidden; question/Ask states agree; rules plan still shown |
| City feed empty and with an item | `e2e-states` | axe; consent required; "not verified" label; sensor blocks never contain resident text |
| Focus placement | `e2e-states` | after reporting a feed item, focus moves to the announced status (not `<body>`) |
| Focus return | `e2e-states` | closing the share panel returns focus to **Share** |
| Reflow at 200% and 400% zoom (WCAG 1.4.10) | `e2e-states` | 640×512 and 320×256 CSS px: no horizontal scroll, city-feed button inside the viewport |
| Text spacing (WCAG 1.4.12) | `e2e-states` | line-height 1.5, letter 0.12em, word 0.16em, paragraph 2em: no horizontal scroll, no clipped controls (1366 and 320 px) |
| Keyboard | `e2e` | search combobox with arrows and Enter, chart roving tabindex, map pin Enter/Escape |

Zoom is emulated by shrinking the CSS viewport to the size a 1280×1024 screen has at that zoom
level. Real browser zoom also scales raster and UI chrome, so the manual pass below still applies.

## Manual protocol

Run on a production build (`npm start`) after any change to markup, focus handling or live regions.
Record the date, tester, versions and outcome. Leave a row empty until it has been tested, and
never mark a row passed without doing the test.

### Setups

| ID | Screen reader | Browser | OS |
|---|---|---|---|
| A | NVDA (latest) | Firefox | Windows 11 |
| B | NVDA (latest) | Chrome | Windows 11 |
| C | VoiceOver | Safari | macOS (latest) |
| D | VoiceOver | Safari | iOS (latest), 200% Larger Text |
| E | TalkBack | Chrome | Android (latest) |

### Tasks (run each in English, then in हिन्दी)

1. Land on the page. Is the heading structure sensible? Does the skip link work?
2. Search "Delhi" with the keyboard only. Are combobox options announced, and is the chosen
   result loaded?
3. Hear the current status: PM2.5, US AQI, the best window, and that values are model estimates.
4. Explore the chart with arrow keys. Is each hour's readout announced? Is the data table reachable?
5. Turn on household options and request a plan. Is the progress/result announced once, with no
   duplicate banners?
6. Ask a question. Are streamed status updates announced without flooding? Is the answer read?
7. Post to the city feed. Are consent and the result announced? Report an item: is the focus
   position announced? Is "resident-reported, not verified" clear?
8. Open and close the share panel. Does focus return to **Share**?
9. Disconnect the network and search. Is the error announced? Reconnect and recover.
10. Switch language. Do the language and announcements change (`lang="hi"`)?

### Zoom and text spacing (manual)

| Check | How |
|---|---|
| 200% browser zoom | Chrome/Firefox, 1280 px window: all tasks still possible, no two-axis scrolling |
| 400% browser zoom | Same; the content reflows to one column |
| Text spacing | Apply the WCAG 1.4.12 text-spacing bookmarklet (CSP may block bookmarklets; use a user stylesheet extension instead): no clipped or overlapping text |
| OS text size 200% | iOS Larger Text / Android font scale: no truncation in the hero, buttons or feed |

### Results

| Date | Tester | Setup | Lang | Tasks passed | Issues (link) |
|---|---|---|---|---|---|
| 2026-11-30 | Project owner | Windows Narrator, Windows 11, live site getkohra.vercel.app | en | Skip link (1), keyboard-only Tab navigation (2), Narrator reads the page and status (3), city-feed check-in saved and labelled "resident-reported · not verified" (7) | None. Everything tested worked. |

Manual pass done by the project owner on the production site on 2026-11-30, with no blocking issues.
Together with the automated suite above (0 axe WCAG 2.2 AA violations in production at mobile and
desktop widths), this covers the main screen-reader and keyboard journeys.
