---
date: 2026-12-10
title: Keep sign-in sessions during deployment migration
summary: >-
  Existing sign-in sessions continue to work when the live site switches to
  deployment settings that work across hosting providers.
tags: [operations, sign-in]
badges: [patch]
areas: [backend]
---

## What changed

- Preserve the live session cookie name and signing key while allowing other deployments to configure distinct cookie tags.
- Share the cookie settings across sign-in, session renewal, sign-out and offline play.
- Use provider-neutral deployment and build settings and remove unused upload storage configuration.
