---
date: 2026-12-09
title: Longer merger review deadline, overturning blocks, and clean resubmission
summary: >-
  Merger reviews now stay open for 24 turns before timing out, seated
  competition authorities can overturn blocked decisions, and blocked deals no
  longer strand acquisition offers in a pending conflict.
tags: [corporations, mergers]
badges: [patch]
areas: [backend, frontend]
---

## What changed

- Merger reviews now give the reviewing minister 24 turns (24 hours) to decide instead of 6 turns, and referred acquisition offers automatically extend their expiry so they cannot lapse during review.
- Blocking a merger now closes any matching pending acquisition offer, and proposing a new offer automatically cleans up expired offers or offers left behind a prior block instead of failing with a pending conflict.
- Seated competition authorities can now overturn a blocked merger review to Clear or Clear with conditions directly from their Cabinet Office, and reviews blocked automatically at the deadline are clearly labelled as Blocked at deadline.
- Mergers that were blocked automatically at the deadline without a ministerial ruling can now be resubmitted for a fresh 24-turn review; explicit ministerial blocks remain binding until the seated authority clears them.
