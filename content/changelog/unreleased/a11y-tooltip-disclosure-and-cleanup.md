---
date: 2026-12-15
title: Improve keyboard access to tooltips and disclosures
summary: >-
  Open info tooltips with keyboard focus and dismiss them with Escape. Mail report
  details and character links can be opened independently.
tags: [accessibility, navigation]
badges: [patch]
areas: [frontend]
---

## What changed

- Keep covered page controls out of the tab order during the experimental page reveal and honor reduced-motion settings.
- Refresh the CEO shareholder address cooldown until Compose becomes available.

## Developer notes

- Check English and German labels against rendered navigation builders and verify the live world map tooltip in the browser fixture. Remove the unused menu and map tooltip modules.
