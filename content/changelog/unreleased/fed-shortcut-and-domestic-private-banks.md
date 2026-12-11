---
date: 2026-12-10
title: Add Fed Chair/FOMC navbar shortcut and default Private Banks to home country sorted by deposits
summary: >-
  Adds a direct Central Bank / Federal Reserve shortcut to Your shortcuts (and
  classic/mobile navigation) for seated Central Bank Chairs and FOMC/committee
  governors, and updates the Private Banks tab to show the player's own
  country's banks first ordered by deposit size with a toggle for all countries.
tags: [banking, central-bank, navigation, ui]
badges: [minor]
areas: [backend, frontend]
---

- Added `centralBankOffice` resolution to `/api/client-nav` and `/api/mobile-dock`
  for sitting Central Bank Chairs and FOMC/committee governors, surfacing a
  direct shortcut (`Federal Reserve` / `Federal Reserve (FOMC)` for the US, or
  `Central Bank` / `Central Bank Committee` elsewhere) inside **Your shortcuts**
  and across desktop, classic, and mobile menus.
- Updated the **Private banks** tab on `/banking` to default to banks in the
  player's own country (`United States (N)` / `All countries (M)` toggle) and
  sort by **Deposits** descending (FX-normalized across currencies when viewing
  all countries), with a one-click switch to all countries if a nation has no
  chartered banks yet.
- Added English and German translations in `messages/*/nav.json` and
  `messages/*/corporations.json` with German parity test coverage.
