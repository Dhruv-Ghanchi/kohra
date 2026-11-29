# Manual screen-reader pass (≈20 min)

Windows: NVDA (free, nvaccess.org) + Chrome/Firefox, or Narrator (Win+Ctrl+Enter) + Edge.
Mark each Pass/Fail with a note, then copy results into `ACCESSIBILITY.md`.

| # | Task | Expected | Result |
|---|---|---|---|
| 1 | Load page, press H repeatedly | Headings announced in a logical order | |
| 2 | Tab to "skip to content" and activate | Focus moves to main content | |
| 3 | Pick a city with keyboard only | Combobox/listbox role and selection announced | |
| 4 | Wait for data load | Loading then result announced (live region) | |
| 5 | Read the AQI/PM2.5 summary | Value, unit and band read as text, not only colour | |
| 6 | Navigate the plan actions list | List with item count; each action and its "why" readable | |
| 7 | Chart | Has a text alternative / table summary | |
| 8 | Ask the assistant a question | Reply announced without moving focus unexpectedly | |
| 9 | City feed: post without ticking consent | Error announced and linked to the checkbox | |
| 10 | City feed: post, then Report an item | Status message announced | |
| 11 | Trigger offline/error state (disconnect network) | Error announced with a recovery action | |
| 12 | Switch language | Page language change announced/read correctly | |

Tester: ____ · Screen reader + version: ____ · Browser: ____ · Date: ____
