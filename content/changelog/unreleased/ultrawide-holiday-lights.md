---
date: 2026-12-27
title: Holiday lights keep their size on wide monitors
summary: The holiday light strand along the navbar keeps round bulbs at a steady spacing on ultrawide screens instead of stretching them across the full width.
tags: [ui, holiday]
badges: [patch]
areas: [frontend]
---

## What changed

The strand previously used a fixed 1280-wide viewBox stretched to the viewport with `preserveAspectRatio="none"`, which smeared every bulb horizontally on wide monitors. It now measures the navbar width and lays out bulbs at a constant 44px pitch, so the strand renders at its intended proportions at any width.
