---
date: 2026-12-16
title: Shorter waits for game update checks
summary: Game update checks run more work in parallel and reuse more of the compiler cache between releases.
tags: [development, releases]
badges: [patch]
areas: [backend]
---

The same lint, formatting, build, and world qualification checks still run before changes can ship.
