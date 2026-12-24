---
date: 2026-12-24
title: Android app dialogs clear the bottom dock
summary: Dialog footers and bottom sheets no longer sit under the Android app's dock and status strip, so buttons like Review development can be reached again.
tags: [mobile, android, ui]
badges: [patch]
areas: [frontend]
---

## What changed

The Android app draws its own bottom dock over the page. Dialogs that fill the screen now reserve that height, as page content already did, so footer buttons and bottom sheets stay above the dock instead of behind it.
