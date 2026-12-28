---
date: 2026-12-28
title: Officials and vacancies page loads again
summary: >-
  Vacant governor seats were arriving without a region code, which crashed the
  Officials and vacancies page; it now lists the real vacancies and links each
  one to its region.
tags: [officials, ui]
badges: [patch]
areas: [frontend]
---

## What changed

- The Officials and vacancies page loads again instead of failing on vacant governor seats.
- Each vacant governor seat is read from its region's stored code, so it shows its name and links to the region page in the right country.
