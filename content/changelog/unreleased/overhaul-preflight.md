---
date: 2026-12-10
title: Validate production configuration at startup
summary: >-
  The server reports missing service configuration when it starts.
  Registration and image uploads pause if their production safeguards are unavailable.
tags: [operations, registration, uploads]
badges: [patch]
areas: [backend]
---

## What changed

- Production multiplayer requires a database URI, session signing secret and explicit scheduler owner.
- Startup reports incomplete Turnstile, object storage, email and monitoring configuration, and disabled retention.
- Operators can explicitly allow registrations without Turnstile or local upload storage while recovering a service.
