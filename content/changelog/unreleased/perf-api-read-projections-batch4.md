---
date: 2026-12-08
title: Leaner account, savings, and coalition API reads
summary: Account, savings, achievement, bill, and coalition requests load only the document fields they need while preserving their responses.
tags: [performance, api, database]
badges: [patch]
areas: [backend]
---

## What changed

- Added explicit read projections across 19 account, savings, achievement, subscription, bill, and coalition routes, including fields consumed by shared helpers.
- Documented the complete-character response contract on the authenticated character route as an intentional full read.
- Removed these 20 routes from the API read projection debt baseline.
