---
date: 2026-12-16
title: Faster game update checks and compilation
summary: Build preparation overlaps dependency installation with compiler cache restoration, and builds skip server source maps when there is no upload.
tags: [development, releases]
badges: [patch]
areas: [backend]
---

The CI test suite runs across six runner jobs to leave more room for builds and world qualification.
