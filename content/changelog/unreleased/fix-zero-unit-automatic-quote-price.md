---
date: 2026-12-15
title: Prevent automatic producers from posting $0 asks when opening volume is zero
summary: Fixed automatic market quoting so plants with zero initial LP volume or zero paying opening demand under a zero floor keep their market/posture ceiling ask instead of tie-breaking down to $0 and selling ramped-up planning output for free.
tags: [economy, corporations]
badges: [hotfix]
areas: [backend, engine]
---
