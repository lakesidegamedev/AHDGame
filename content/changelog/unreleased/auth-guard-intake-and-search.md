---
date: 2026-12-15
title: Request handling and character search improvements
summary: Character search applies filters consistently across character names and account names. Oversized JSON requests are rejected during intake.
tags: [character search, request validation, route checks]
badges: [patch]
areas: [backend]
---

Character search returns a bounded set of results in a consistent order. The API checks JSON size in UTF-8 bytes as it reads the request. Automated route checks verify that handlers act on authentication outcomes.
