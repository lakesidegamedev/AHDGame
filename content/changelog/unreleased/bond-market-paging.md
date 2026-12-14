---
date: 2026-12-14
title: Load the bond market one page at a time
summary: >-
  The bonds tab asks the server for a page of issues and its tab counts instead of downloading the whole bond book, so it opens on a phone.
tags: [market, performance]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- The bond market listing is filtered, sorted and paged on the server, ten issues at a time.
- The Corporate and Sovereign tabs, the defaulted toggle, the availability filter, search and the sort buttons all run as part of that request instead of over a full download.
- The overview preview still asks for its five rows only.
