---
date: 2026-12-10
title: Preserve BSON types in retention archives
summary: >-
  Retention archives preserve MongoDB numeric types, and pruning leaves rows in
  the database if a numeric field changed type during archiving.
tags: [retention, storage]
badges: [patch]
areas: [backend]
---

## What changed

- Preserve numeric BSON types in retention archive parts and verify source rows
  still have the archived BSON types before deleting them.
