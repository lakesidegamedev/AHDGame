---
date: 2026-12-27
title: UK Budget income tax changes save and table correctly
summary: The UK Budget page now offers separate low, middle and high income tax and capital gains levers, so a UK Chancellor or acting Prime Minister can change income tax rates without hitting "Unknown UK tax measure".
tags: [government, economy]
badges: [patch]
areas: [backend]
---

## What changed

The UK Budget page listed the old single income tax law. Picking a rate on it and previewing, saving or tabling the Budget failed with "Unknown UK tax measure" because the Budget compiler works on the separate low income, middle income and high income tax levers (and the matching capital gains levers), not the consolidated law.

The page now lists those per-tier tax levers with their live rates, and the Budget refuses the old consolidated lever with a plain instruction instead of failing later in the compiler.
