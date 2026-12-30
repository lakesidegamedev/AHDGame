---
date: 2026-12-30
title: Saving operating budgets also saves an owner-CEO's salary
summary: >-
  On a private company you own outright, a new CEO salary now shows in Change
  from edits and is saved when you press Save budgets.
tags: [corporations]
badges: [patch]
areas: [frontend]
---

An owner-CEO's salary field sat in the operating budgets table but sat outside the panel's edit summary: changing it showed no Change from edits, and Save budgets sent only marketing, logistics and R&D, silently dropping the salary. The salary now counts towards Change from edits, Total overhead and projected operating income, Reset clears it, and Save budgets saves it alongside the other three budgets.
