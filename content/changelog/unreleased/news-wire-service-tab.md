---
date: 2026-12-09
title: Move National Wire Service dispatches to a dedicated News tab
summary: >-
  Separates automated National Wire Service posts from the main News feed into
  their own Wire Service tab with category filters.
tags: [news, ui]
badges: [minor]
areas: [frontend, backend]
---

## What changed

- Removed automated **National Wire Service** dispatches from the default **News** tab so player-authored articles are easier to browse.
- Added a **Wire Service** tab on `/news` (also linkable via `/news?tab=wire`) backed by `GET /api/news?feed=wire`.
- Added category filter pills (**All**, **Executive**, **Legislation**, **Election**, **Judicial**, **Sovereign**, **General**) on the **Wire Service** tab.
