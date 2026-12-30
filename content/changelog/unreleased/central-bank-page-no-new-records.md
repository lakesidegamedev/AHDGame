---
date: 2026-12-30
title: Viewing a central bank page no longer adds a country's bank
summary: Opening the central bank page of a country that is not in the world created an empty bank record for it. The page now says the country has no central bank yet.
tags: [interface]
badges: [patch]
areas: [backend]
---

Opening the central bank page of a country that is not in the world used to create an empty bank record, which the turn then tried to process. The page now only reads what is there and says the country has no central bank yet. Countries already in the world are unaffected.
