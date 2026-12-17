---
date: 2026-12-17
title: Keep active antitrust orders in place when no sites qualify
summary: Listing, closing or spinning off sites can no longer clear an antitrust order without action while the group is still at or above the limit. Sites that contribute nothing to the measured share are left alone.
tags: [corporations, antitrust]
badges: [patch]
areas: [backend]
---

## Developer notes

- Distinguish an already compliant group from one that has no eligible directly owned sites, including when a subsidiary holds the relevant capacity.
