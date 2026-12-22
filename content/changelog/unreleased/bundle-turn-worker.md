---
date: 2026-12-21
title: Pre-bundle production turn worker during build
summary: >-
  The turn worker runtime now compiles into a single production bundle during the image build instead of recompiling thousands of TypeScript modules on every container restart, cutting worker cold starts from minutes to seconds so deploys verify cleanly.
tags: [deploy, turn-worker, performance]
badges: [patch]
areas: [backend, engine]
---

## Developer notes

- `scripts/build-with-cache-recovery.mjs` bundles `scripts/turn-worker-runtime.ts` to `.next/turn-worker.cjs` via `esbuild` right after `next build` succeeds and before image packaging prunes dev dependencies.
- `scripts/turn-worker.ts` stays a lightweight dispatcher that runs `.next/turn-worker.cjs` when present in production and falls back to `scripts/turn-worker-runtime.ts` under Vitest, local development, or when `AHD_TURN_WORKER_NO_BUNDLE=1` is set.
