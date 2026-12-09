---
date: 2026-12-09
title: Move advisory CodeQL and Semgrep registry push scans off development
summary: Run CodeQL on a daily schedule plus main pushes and run advisory Semgrep community rules on schedule, manual dispatch, and main pushes instead of every development commit.
tags: [ci, performance, security]
badges: [patch]
areas: [backend]
---

Moves 26-minute advisory CodeQL scans off every `development` push to a daily schedule (keeping `main` push and manual dispatch coverage) and limits advisory Semgrep OSS registry scans to `main`, schedule, and manual dispatch while keeping blocking Semgrep `custom-rules` active on every PR.
