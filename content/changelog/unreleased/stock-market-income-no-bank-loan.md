---
date: 2026-12-29
title: Stock market Income column shows gains and losses again
summary: A company with no bank loan was showing Unavailable in the stock market Income column. It now records zero loan interest and displays its settled income, green for a gain and red for a loss.
tags: [stocks, economy, ui]
badges: [patch]
areas: [backend]
---

## What changed

- Corporations with no bank loan now publish a zero bank loan interest figure for the turn instead of leaving the field off. Most stock market listings had no figure, so the Income column read Unavailable across the global, national and sector views.
- With settled figures in place, the stocks table shows a green gain with a plus sign for profitable companies and a red loss for loss-making companies.
