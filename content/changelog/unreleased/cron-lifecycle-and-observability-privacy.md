---
date: 2026-11-14
title: Reliable turn scheduling and safer diagnostics
summary: Turn scheduling handles repeated initialization safely, and memory watchdog reports retain bounded diagnostic data.
tags: [turns, observability]
badges: [patch]
areas: [backend]
---

Turn scheduling checks game state before replacing timers and reports initialization failures to admins. Stopping the scheduler cancels pending automatic retries. Error logs redact paths and connection details, and the memory watchdog reports a single bounded diagnostic summary when it trips.
