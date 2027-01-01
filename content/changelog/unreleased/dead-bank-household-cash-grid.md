---
date: 2027-01-01
title: Wound-up banks collect household repayments on the cash grid
summary: >-
  A dead bank's household loan repayments now use the same whole-cent cash
  grid as a live bank, so a trillions-scale household pool no longer stops the
  banking step of a turn.
tags: [economy, banking]
badges: [patch]
areas: [engine]
---

Recoveries from a wound-up bank's household loan book could be refused when the
household cash pool or the receiving Treasury balance was very large, because
the repayment amount could not be held exactly at that scale. Both the batched
and the per-loan paths now round the collected principal and interest to the
pool's cash grid before moving it, exactly as the live household loan book
already does.
