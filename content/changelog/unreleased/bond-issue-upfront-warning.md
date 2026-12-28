---
date: 2026-12-28
title: Bond issue screen shows what funds now
summary: >-
  The bond issue form now separates what the market funds at issuance from what
  places over later turns, marks the upfront limit on the slider, and asks for
  confirmation before issuing more than the pool will fund now.
tags: [bonds, ui]
badges: [patch]
areas: [frontend]
---

The issue form now shows two figures side by side: the amount the bond market pool funds when the bond prices, and the part that stays unsold and sells over later turns. It also estimates how many turns the unsold part takes at the current placement pace, and marks the upfront limit on the face value slider. Issuing above that limit now needs a second click that repeats what you receive now and what waits. Unsold units still pay no coupon and are not debt until they sell.
