---
date: 2027-01-02
title: Three more unused economy features removed from the code
summary: >-
  A smaller government budget scale, live material prices for builds, and builds
  that wait for delivered materials have been deleted. None was ever switched on
  in a running world, so nothing changes in play.
tags: [economy, maintenance]
badges: [patch]
areas: [backend]
---

Three economy features had been built but were not in use in any running world.
They covered a smaller scale for government budgets, build prices that followed
the live price of materials, and builds that only progressed as materials were
delivered.

The code is now gone. Build costs, build times, refunds and government payments
work exactly as before. The two build switches are gone from the market admin
page, and an economy reset also clears any old setting still stored for them.
