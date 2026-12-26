---
date: 2026-12-25
title: Cash-rich governments call high-coupon bonds early
summary: Treasuries sitting on excess cash above bank claims, due maturities, a quarterly deficit buffer, and a 25% GDP reserve can now call seasoned high-coupon sovereign bonds early at par instead of hoarding cash while paying elevated interest.
tags: [economy, bonds, treasury]
badges: [minor]
areas: [backend]
---

## What changed

When both `treasuryCashLedgerEnabled` and `sovereignEarlyCallEnabled` are on, the turn processor checks each non-bailed-out country before loading due maturities. If free treasury cash stays safely above due maturities, a quarterly deficit buffer, and 25% of annual GDP, the country advances up to two seasoned high-coupon bonds (at least two years old with at least one year remaining) to mature on the current turn at par through the existing guarded maturity settlement pipeline. Restructured, defaulted, and already-claimed bonds are skipped.
