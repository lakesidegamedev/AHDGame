---
date: 2026-12-19
title: Investment banks can set their own lending rate
summary: An investment charter can now set its lending offset from the Rates panel, so its corporate loans no longer stay priced off the rate it carried over from an earlier charter. The console also stops showing a deposit ceiling and branch-network share for a bank with no branch network.
tags: [banking, economy]
badges: [minor]
areas: [frontend, backend]
---

## What changed

- An investment charter now sets its lending offset (lending-only rate control) from the Deposits & Rates tab and through the bank rates endpoint. Deposit offsets remain limited to retail and universal charters, which still take deposits.
- Switching to a charter with no branch network removes the stored deposit ceiling and branch capacity share, and the console shows lending headroom from the bank's own cash instead of a deposit-network ceiling.
