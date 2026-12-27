---
date: 2026-12-26
title: Pure rules for corporate ethics ranking, operating licenses, and LBO underwriting
summary: Adds foundational portable rule modules for corporate ethics scoring (S#173), foreign operating license conditions and company-ban infamy (S#263, S#57), and bank-backed leveraged buyout underwriting (S#218).
tags: [corporations, governance, banking]
badges: [minor]
areas: [backend]
---

## What changed

- Added `src/lib/corporations/rules/ethicsRanking.ts` (`computeCorporateEthicsScore`, `rankCorporationsByEthics`) scoring corporations 0 to 100 across board reputation, scandals, antitrust exposure, share dilution/buyback abuse, and operating restrictions (S#173).
- Added `src/lib/corporations/rules/foreignOperatingLicense.ts` covering suspension (12 to 24 turns), revocation freeze/re-entry windows (12 / 48 turns), license condition breach checks, and justification-based ban infamy deltas (S#263, S#57).
- Added `src/lib/corporations/rules/leveragedBuyout.ts` underwriting bank commitment letters against a 15% equity floor, 6.0x pro-forma debt/EBITDA cap, and 1.5x interest coverage floor (S#218).
