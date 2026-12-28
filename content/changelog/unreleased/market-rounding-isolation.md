---
date: 2026-12-28
title: Companies that spend everything keep trading
summary: A company that spent its whole balance in the market could be kept from buying for a turn over a rounding error far smaller than a cent. It now trades normally, and those turns finish faster.
tags: [bugfix, performance]
badges: [patch]
areas: [backend]
---

Adding up thousands of trades can put a total a few millionths past a company's balance. The market treated that as an overdraft, kept the company out of buying and then worked out the whole turn's trade a second time. Differences that small are now settled at the exact balance. A real overdraft is still caught.
