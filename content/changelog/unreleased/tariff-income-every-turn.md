---
date: 2027-01-02
title: Tariff income now arrives every turn
summary: >-
  A national tariff now pays into the budget every turn. It used to show up on
  about one turn in four and read as zero the rest of the time.
tags: [economy, budget]
badges: [patch]
areas: [backend]
---

Countries with a national tariff were losing most of the income from it. On most
turns the budget saw that imported goods had come in without paying a duty at
the border and wrote the whole tariff off as zero. About one turn in four it
used the full figure, so the budget page jumped up and down.

The budget now counts the national tariff rate on the country's imports every
turn. If the duty collected at the border is larger than that, the larger figure
is used. The two are never added together. Tariff rates have not changed.
