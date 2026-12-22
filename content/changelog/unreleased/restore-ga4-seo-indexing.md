---
date: 2026-12-20
title: "Restored consent-gated Google Analytics and cleaned up search indexing"
summary: >-
  Re-enabled consent-gated Google Analytics (GA4) and ads.txt for ad-network
  verification, removed player news and individual patch-note stubs from the
  sitemap, and expanded the running-for-office and API guides.
tags: [engineering, seo, privacy]
badges: [patch]
areas: [frontend]
---

## What changed

- Restored consent-gated Google Analytics (GA4, Consent Mode v2) on the web app and static landing page, and restored `ads.txt`.
- Removed `/news` and individual `/changelog/*` patch-note pages from `sitemap.xml` and marked them `noindex` so search and ad-quality crawlers evaluate the site on its guides and core pages.
- Expanded the Running for Office and API Automation guides.
