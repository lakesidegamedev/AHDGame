---
date: 2026-12-10
title: Quarterly reports feed the share price
summary: >-
  Quarterly reports are generated automatically every 12 turns and the latest
  report now moves the share price through a documented, bounded multiplier.
  CEOs can still publish a report by hand.
tags: [corporations, shares]
badges: [minor]
areas: [fullstack]
---

## What changed

- Quarterly reports are generated automatically every 12 turns from earned sector revenue and the rolling earnings history.
- The corporation overview shows a comparison of recent quarterly reports with values scaled to billions, millions, or thousands.
- Share price now depends on the latest quarterly report through a multiplier bounded to 0.65-1.35: a net-income margin against a 10% baseline, plus revenue growth against the previous report.
- Report figures are in the corporation's home currency and measured per turn, so the margin the multiplier reads is the corporation's real one.
