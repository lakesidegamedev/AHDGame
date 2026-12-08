---
date: 2026-12-08
title: Skip redundant CI compiler cache downloads
summary: The cache warmer checks whether a Turbopack cache already exists before downloading it or preparing a build runner.
tags: [performance, ci, build]
badges: [patch]
areas: [backend]
---

## What changed

- An exact Turbopack cache match lets the background warmer skip the cache download, dependency installation, and build setup.
- When the exact cache is missing, the warmer still tries to reuse an earlier cache before running Next.js and saving a new one.
