---
date: 2026-12-26
title: Automatic translation and expanded non-English support
summary: Added automatic DeepSeek-compatible translation for player text with caching and original-text toggles, expanded character names to international scripts, and updated moderation and terms for all languages.
tags: [i18n, translation, moderation]
badges: [minor]
areas: [frontend, backend]
---

## What changed

- Added automatic translation for news posts, news titles, news replies, received mail, bill discussions, party discussions, and player bios with a `Show original` / `Show translation` toggle.
- Added a 30-day cached translation backend (`POST /api/translate`) supporting DeepSeek or OpenAI-compatible providers and falling back gracefully to original text when unconfigured.
- Added language heuristics for English, German, Spanish, French, Portuguese, Italian, and non-Latin scripts.
- Expanded character name validation to allow international Unicode letters and numbers alongside spaces, hyphens, and apostrophes while rejecting control characters and disallowed symbols.
- Extended slur screening to check English translations of non-English news posts, mail, and legislative discussions, failing open if translation is unavailable.
- Updated the Terms of Service to welcome non-English text while keeping community conduct rules active across all languages.
