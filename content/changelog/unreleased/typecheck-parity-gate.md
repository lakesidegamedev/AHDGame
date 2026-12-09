---
date: 2026-12-09
title: Typecheck names its compiler and falls back safely
summary: The partitioned typecheck logs which compiler it used, discards caches written by a different compiler, and a tsc parity check runs nightly.
tags: [ci, tooling]
badges: [patch]
areas: [fullstack]
---

## Developer notes

- Print `[typecheck] engine=<tsgo|tsc>` on every run, so a silent fallback to the slower compiler is visible in CI logs.
- Treat a cache with no recorded engine as a mismatch, so stamps written by `tsc` are never trusted by `tsgo` or the reverse.
- Stop handing out queued partitions after the first failure, keeping peak memory down on a 16 GiB runner.
- Add a nightly `Typecheck parity` workflow that runs the pinned JS `tsc` from a clean cache, so a divergence between the two compilers cannot reach main unnoticed.
