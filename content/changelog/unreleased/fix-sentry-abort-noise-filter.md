---
date: 2026-12-08
title: Keep request cancellation out of error reports
summary: Browser map cancellations and confirmed incoming client disconnects no longer clutter error reporting.
tags: [observability, sentry, maps, reliability]
badges: [patch]
areas: [fullstack]
---

## What changed

- Map loading preserves expected browser cancellations without reporting them as map failures or hiding a later failure on retry.
- The Ask drawer no longer reports a confirmed client disconnect during an incoming request body read as a server error.
- Browser error reporting filters exact cancellation signatures. Server reporting filters confirmed Node incoming HTTP disconnects.
- Map deadlines, HTTP and JSON failures, custom abort reasons, database errors, turn failures and errors with additional exceptions remain reportable under the new filters.
