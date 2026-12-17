---
date: 2026-12-16
title: Enforce Autopilot’s plant spending limit
summary: Autopilot now shares one spending limit for opening and expanding plants each turn. If a new site cannot fit within the limit, Autopilot will not open it automatically.
tags: [corporations, autopilot]
badges: [patch]
areas: [engine]
---

## Developer notes

- Use 15% of opening cash above the reserve as the shared budget, including the entry fee. Builds you explicitly approve and wear replacement keep their existing rules.
