---
date: 2026-12-16
title: Keep corporate ballots tied to the person they name
summary: Confidence votes require a sitting CEO, and a director recall cannot remove a replacement elected on the same turn.
tags: [corporations, governance]
badges: [patch]
areas: [engine, backend]
---

## Developer notes

- Table confidence ballots without a matching incumbent and clear recalls when the seat occupant changes before resolution.
- Test an empty weighted class separately from an eligible class that casts no votes.
