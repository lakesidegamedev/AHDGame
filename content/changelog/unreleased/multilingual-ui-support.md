---
date: 2026-12-26
title: Multilingual interface support for German, Spanish, French, Portuguese, and Italian
summary: Menus, settings, navigation, and the tutorial are now available in English, Deutsch, Español, Français, Português, and Italiano, with automatic browser language detection on first visit.
tags: [i18n, ui, accessibility]
badges: [minor]
areas: [frontend]
---

## What changed

You can now switch the interface language between English, Deutsch, Español, Français, Português, and Italiano in Settings. On your first visit without a saved language cookie, the game reads your browser's `Accept-Language` header to pick a matching supported language before falling back to English.

The German message catalog has been brought to full parity with English across all 17 namespaces, and complete Spanish, French, Portuguese, and Italian catalogs have been added. Language settings copy now notes that player-written content in other languages is automatically translated when displayed.
