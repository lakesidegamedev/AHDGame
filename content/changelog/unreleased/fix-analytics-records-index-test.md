---
date: 2026-12-08
title: Align bootstrap index coverage with analyticsRecords retention index
summary: Update legacyCollections test and primary-key index policy table now that retention indexes cover analyticsRecords.
tags: [database, testing, mongodb]
badges: [patch]
areas: [backend]
---

## What changed

- Expect `analyticsRecords` to have its bootstrap retention index (`analyticsRecords_value`) in `legacyCollections.test.ts`.
- Remove the retired `analyticsRecords` primary-key-only exemption from `PRIMARY_KEY_INDEX_POLICIES` in `collectionIndexCoverage.ts`.
