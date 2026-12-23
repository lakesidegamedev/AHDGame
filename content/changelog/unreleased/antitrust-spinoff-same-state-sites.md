---
date: 2026-12-23
title: Antitrust spin-off moves every ordered site
summary: Complying with a break-up order by spinning off a local corporation now moves all of the ordered sites, even when the group holds several of them in the same state.
tags: [antitrust, corporations]
badges: [patch]
areas: [backend]
---

## What changed

Complying with an antitrust break-up order by spinning off a local corporation now moves every ordered site, even when the group holds several of them in the same state. Previously the second site in the same state hit the sector site-identity rule, so the request failed after the first site had already moved.
