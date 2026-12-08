---
date: 2026-12-08
title: Deduplicate producer receipt chunks and overlap root compression
summary: Deduplicate known chunk IDs before compression, overlap root manifest encoding with chunk staging, and raise the chunk batch cap to 12 MiB.
tags: [economy, performance, turn-engine]
badges: [patch]
areas: [engine]
---

Producer receipt storage now skips duplicate chunk hashing and compression for known IDs, overlaps root manifest compression with chunk writes, and streams staging inserts under a shared 12 MiB cap while preserving exact receipt digests and bytes.
