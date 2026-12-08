---
date: 2026-12-08
title: Bound the storage used by history maintenance
summary: >-
  The history maintenance job can archive and remove older telemetry, turn
  logs, and financial snapshots in small batches while keeping the rows used
  by portfolio charts, leaderboard comparisons, and clock recovery.
tags: [retention, performance]
badges: [patch]
areas: [backend]
---

## What changed

- With `RETENTION_ENABLED=1` and R2 configured, each maintenance pass archives up to 20,000 eligible rows per collection and deletes in batches of at most 100. Security telemetry has a lower cap of 256 rows per pass because each row contains an entire market snapshot. The capped policies skip database compaction. Dry runs report candidate counts up to the same cap.
- Corporation portfolio history keeps every snapshot in the last 720 turns and at least the 500 newest chart rows per corporation. Wealth history keeps 168 turns plus the snapshots needed for the 24-turn comparison, even when a venue has gaps.
- Security research telemetry keeps its 504-turn export window. PostHog delivery claims keep 2,160 turns. The player wealth record and character activation anchors are excluded from pruning.
- Turn logs must be older than both 2,160 turns and 90 days before archiving. Clock recovery keeps the latest successful log for the current iteration. The hourly admin view keeps its 24-hour query and no longer creates a TTL. The held migration removes the old 24-hour index once all instances are running the updated route.
- Fresh worlds get the same 48-hour wire TTL used by the live writer. Live index reconciliation skips TTL builds so an operator can review any expired backlog before enabling one.
- The all-time market chart still needs historical intraday extremes and share-trade volume. Share trades also provide the transaction audit trail. Player mail supports inboxes, sent folders, moderation, and system message deduplication. Metric series already have write-side limits, and retired pageview data has a separate held removal migration.
