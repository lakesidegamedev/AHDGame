---
date: 2026-12-08
title: "Structured logging for elections and turn diagnostics"
summary: >-
  Election processing, party departures, region transfers, stock refreshes and
  memory diagnostics now use consistent structured logs.
tags: [observability, logging]
badges: [patch]
areas: [backend, engine]
---

Migrated 74 console calls across ten modules to the shared logger, preserving
component labels and adding structured identifiers, counts and diagnostic data.
Errors pass the original exception to the logger for Sentry capture. Updated
heap watchdog log assertions and removed only the ten completed console baseline
entries.
