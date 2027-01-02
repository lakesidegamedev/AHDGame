---
date: 2027-01-02
title: Plants name the input that is really short
summary: >-
  A plant held back by one scarce input no longer lists its other inputs as short.
  Production, sales and prices are unchanged.
tags: [economy]
badges: [patch]
areas: [backend]
---

When one input ran short, a plant bought less of everything else to match. The inputs screen
then listed those other inputs as missing and not delivered, even though plenty was on sale.

The screen now shows a shortage only for inputs the plant could not get enough of. Companies
run by the game read the same figures, so they no longer see shortages that were not there when
deciding what to build or reopen.
