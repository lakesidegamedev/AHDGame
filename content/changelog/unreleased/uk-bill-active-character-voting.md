---
date: 2026-12-28
title: Bill pages follow your active character
summary: >-
  Players with more than one character now see the correct voting controls and
  cast votes as the character they have selected, on national and state bills.
tags: [legislation, voting, accounts]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- National bill pages, their API and bill actions now resolve the account's active character, so a seated legislator can vote and cosponsor on the character they selected instead of an older character on the same account.
- State legislature bill lists use the same active-character resolution, so vote controls agree with the selected character there too.
