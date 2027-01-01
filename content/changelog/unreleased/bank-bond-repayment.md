---
date: 2026-12-31
title: Repaid bonds held by a bank now go back to the bank
summary: >-
  When a government bond held by a bank matured, the repayment was paid into
  the parent company's cash. It now goes into the bank's reserves.
tags: [banking, bonds]
badges: [patch]
areas: [backend]
---

Banks buy government bonds with their own reserves. When one of those bonds matured, the money went to the company that owns the bank instead of back to the bank, which could leave the bank short of cash. From this release, repayments go into the bank's reserves. Money already paid to the wrong place is not moved by this change.
