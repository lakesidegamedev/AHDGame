---
date: 2027-01-02
title: Accurate law previews, lever notes everywhere, and modal parity
summary: >-
  Law pickers now show projected condition-point changes adjusted for crowding,
  currency symbols, spectrum labels, and timing notes. Direct lever notes now
  appear on review, bill, policy, and metric screens.
tags: [legislation, ui]
badges: [patch]
areas: [backend, frontend]
---

- **Guided law picker previews:** shows projected condition-point changes after diminishing returns (marking crowded measures), country currency symbols without leading plus signs on fixed allocations, spectrum rung labels, and a timing and funding note.
- **Direct game-rule lever notes:** computes the actual phase-in turn count for partial or full swings, respects active world flags for wage floors and monopoly charges, clarifies L04 repeal wording, and now renders on the review step, bill overview, bill voting cards, National Policy book, and Metric Board.
- **Bill detail accuracy:** shows the law family title instead of the proposed option title, derives Left, Center, or Right direction, compares live proposed and current profiles consistently, shows numeric condition points beside Favorable or Unfavorable labels, removes the hardcoded 7-rung default index, and uses phased-in tax rates on national tax sliders.
- **Japan cabinet and regional parity:** Japan's cabinet bill modal now shows law descriptions and Current-to-Proposed fiscal and metric comparisons, minimum wage notes show for new-generation laws as well, and regional bill effect summaries use the country's currency symbol.
