---
date: 2026-12-18
title: Spin-offs can inherit parent technology
summary: When spinning off a subsidiary you can leave researched technology with it, priced at no less than its research cost with an optional premium for the parent.
tags: [corporations, subsidiaries, technology]
badges: [minor]
areas: [fullstack]
---

## What changed

The spin-off popup now offers to transfer the parent's unlocked technology to the new subsidiary. The parent loses those technologies and must research and buy them again. The subsidiary pays a mandatory minimum equal to each node's research cost valued at the standard tech asset rate (45,000 per R&D point), plus any optional premium the parent sets, out of its starting working capital.

## Developer notes

- New `transferTechNodeIds` and `techTransferPremiumLocal` fields on the spin-off route and command; nodes must be parent-owned, inside the subsidiary's tree, and not part of the free passed-decade baseline.
- The parent update pulls the transferred nodes, credits the transfer price, reverses moved strength grants and frontier research points, and clears decade lane commitments it no longer owns any node for.
- New balanced ledger type `corp_tech_transfer` (seller credit and buyer debit rows).
