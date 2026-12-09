---
date: 2026-12-09
title: Remove unused game UI and break import cycles
summary: Simplify shared game modules and remove unreferenced UI and admin code.
tags: [architecture, cleanup]
badges: [patch]
areas: [fullstack]
---

## Developer notes

- Break nine two-module import cycles and one sovereign debt cycle while preserving the existing module exports.
- Remove unused central bank tabs, cabinet and conflict components, standalone corporation notices, and the unused admin campaign manager override.
- Classify reset recovery as a manual admin route and resolve explicit event approval and retirement paths in the route audit.
