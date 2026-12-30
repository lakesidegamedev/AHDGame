---
date: 2026-12-30
title: World server stops raising A House Divided integration warnings
summary: >-
  The startup integration audit now runs only for the main production deployment,
  so sister deployments such as the world server no longer raise false alerts about
  services they deliberately do not run.
badges: [patch]
areas: [backend]
---

## What changed

- The production start-up audit of optional integrations (alerts webhook, Turnstile, object storage, email, retention and error tracking) now applies to the main production deployment only. Named deployments such as the world server skip the audit and continue to enforce the required database, signing secret and scheduler ownership checks.
