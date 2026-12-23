---
date: 2026-12-22
title: Clear message when sign-in cannot reach the server
summary: The login and password reset pages now show a plain retry message when the server reply cannot be read, instead of a browser parse error.
tags: [auth, login, ux]
badges: [patch]
areas: [frontend]
---

## What changed

Signing in or resetting a password during a brief connection drop now says the server could not be reached, instead of showing the browser's raw error text.
