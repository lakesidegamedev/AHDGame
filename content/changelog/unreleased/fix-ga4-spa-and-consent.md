---
date: 2026-12-22
title: "Fixed GA4 client navigation tracking and restored non-EEA Consent Mode defaults"
summary: >-
  Added a Google Analytics page_view tracker for Next.js client-side route
  transitions and restored region-scoped Consent Mode v2 defaults so non-EEA
  traffic records unless rejected.
tags: [engineering, privacy]
badges: [patch]
areas: [frontend]
---

## What changed

- Added `GoogleAnalyticsTracker` to send GA4 `page_view` events on Next.js client-side route changes (excluding `/privacy` and store-app builds).
- Restored pre-November region-scoped Consent Mode v2 defaults (denied in the EEA, UK, and Switzerland until accepted; `analytics_storage` granted elsewhere unless rejected).
- Updated the `/privacy` policy page and static landing cookie banner copy to match.
