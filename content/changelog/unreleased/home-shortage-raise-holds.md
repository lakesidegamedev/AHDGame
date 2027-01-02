---
date: 2027-01-02
title: Producers keep their higher price while their own country is short
summary: >-
  When shoppers at home go short, local producers now hold the price those shoppers
  will pay instead of falling back to the world price and selling abroad.
tags: [economy]
badges: [patch]
areas: [backend]
---

An earlier fix let a producer ask more when its own country was short. It rarely held.
Producers with a chosen premium ignored it, and the rest dropped back to the world price
whenever other countries had plenty, even where a trade ban kept those goods out. Their
output then went abroad while shoppers at home went without.

The higher price now holds as long as shoppers at home would still buy everything local
producers offer. It rises in the same steps as before and never passes what those shoppers
will pay. Chosen discounts, fixed prices and cost-plus prices work as before.
