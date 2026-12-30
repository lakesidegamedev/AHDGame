---
date: 2026-12-29
title: Core country figures are checked against published data
summary: >-
  A core country's opening population or economy that is more than 10% from its
  published figure now needs a written reason, and copied data is caught.
tags: [countries, eras, data]
badges: [patch]
areas: [engine]
---

The checks that run before a world opens now compare each core country's population and economy with the IMF, World Bank or UN figure for that year. A gap over 10% fails unless the reason is written down, and the list of reasons cannot grow. There are 19 on it today: 7 in 1979, 3 in 1991, 6 in 2019 and 3 in 2027. Numbers within 2% of another year's now count as copied, so changing a copy slightly no longer hides it. 1953 has no comparison yet because the published series start later.
