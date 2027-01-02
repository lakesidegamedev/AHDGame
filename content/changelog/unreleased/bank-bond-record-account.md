---
date: 2027-01-02
title: Money check follows a bank's bond income to the right account
summary: >-
  Interest and repayments on bonds a bank owns were logged against the parent
  company's cash, which raised false alarms in the money check. No balances change.
tags: [banking, bonds]
badges: [patch]
areas: [backend]
---

Interest and repayments on bonds a bank owns are paid into the bank's reserves. The
internal money check counted them as the parent company's cash, so each large repayment
looked like missing money. It now leaves them out of the company's cash. Nobody's balance
was wrong and none has changed.
