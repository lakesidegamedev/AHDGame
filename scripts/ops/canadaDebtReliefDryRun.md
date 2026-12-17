# Canada debt relief: T699 dry run for ticket #2014

**Decision for review, not an instruction to apply.** Compare normal maturity with paying two Canadian issues in cash at their existing T708 maturity. Do not edit coupons, accelerate maturities, write down principal, change existing claims, or repay any historical interest. No production code, migration or database action is included in this PR.

## Evidence and scope

Iteration 3, T699 snapshot. Canada has 132 live sovereign issues with no haircut; their face (C$4,371.257B) and fixed coupons (C$660.669B/year) reconcile to the budget. Revenue is C$2,862.511B/year, spending C$3,902.787B/year, and the deficit excluding interest is C$379.607B/year. The active Cabinet treasury holds C$12,573.489B; legacy funded cash is zero. The signed fiscal balance and departmental accounts are not funding sources.

The Dec 14 inflation audit verified that an accounting discontinuity in T635 drove up measured money growth and inflated the T636 reading, and that accounting v5 restored like-for-like growth by T647. It did not estimate a counterfactual bond coupon. T624 (14.25–15.75%) predates that break. T636 (29.25–30.75%) has the strongest timing overlap. T648 (29.25–30.75%) and T660 (25.75–28%) printed after the accounting correction but during the rates/expectations unwind; that makes them candidates for review, not proven erroneous contracts. T672/T684 (16.75–19%) and T696 (10.75–13%) are not targets.

The proposed scope is the two T660 issues already due at T708: `cd34aa3fa25b63fe7cee3994` (C$411.065B at 25.75%) and `31be4818009ffeb3f0b72a34` (C$9.757B at 26.25%). They carry C$108.410B of annual interest together. The other four T660 issues (C$185.378B, including C$97.567B at 28% to T2100) are excluded, as are all T636/T648 issues. Consider any longer-dated relief separately, only on freshly valued, voluntary terms; an early payment at par is not equivalent to keeping a high coupon through maturity.

## Scheduled maturities and funded alternatives

C$ billions, gross face before any rollover. These are the existing bonds due within the next 48 turns, not projected new issuance:

| Turn | Gross face due | Pool face eligible at observed appetite | Existing annual coupon |
| ---- | -------------: | --------------------------------------: | ---------------------: |
| T708 |        466.243 |                                 460.562 |                109.736 |
| T720 |        527.696 |                                 525.580 |                 86.882 |
| T732 |        591.722 |                                 591.694 |                 99.918 |
| T744 |        430.192 |                                 430.185 |                 47.453 |

Total gross face due: C$2,015.853B. `publicFloatSovereignNovation.ts` normally exchanges eligible pool-held face at par for 48-turn debt at current prime, with no transfer of cash on those units. Observed CAD pool appetite (1.703 versus the 1.2 full-acceptance threshold) implies full pool rollover at the snapshot rate of 10.75%, also the coupon on the largest T696 issue. Registered holders and any unrolled units follow normal funded maturity settlement from the active Cabinet treasury. The separate market refunding route uses live prime plus applicable term/risk spreads and requires market funding; there is no projected cash shortfall for this maturity. The budget's stored 2.5% rating rate is not a refinancing quote. Requote appetite, rates, claims and spendable cash at settlement.

| T708 outcome, C$ billions                        | Normal maturity | Cash-redeem only the two T660 issues |
| ------------------------------------------------ | --------------: | -----------------------------------: |
| Face rolled at 10.75% across the five due issues |         460.562 |                               39.745 |
| Treasury principal cash outflow                  |           5.682 |                              426.498 |
| Cash after principal, at snapshot balances       |      12,567.808 |                           12,146.991 |
| Debt after maturity, before new issuance         |       4,365.575 |                            3,944.759 |
| Annual interest saved vs T699                    |          60.226 |                              105.464 |
| Remaining annual interest                        |         600.442 |                              555.205 |
| Remaining annual deficit                         |         980.049 |                              934.811 |

Relative to normal maturity, the proposal trades an additional **C$420.816B** of Cabinet treasury cash for the same reduction in debt and **C$45.238B/year** less interest at snapshot terms. These are annual run rates immediately after the T708 event, not cash savings booked before T708 or an annual forecast. Common coupons, taxes, appropriations, new quarterly issuance, and later maturities are held out of the comparison. Principal is a financing outflow, not an operating expense. Run the exact snapshot arithmetic with `node scripts/ops/canadaDebtReliefDryRun.mjs`.

## Holder impact and approval gate

All holders get the original coupons due through maturity, with no change to accrued or frozen claims. The two issues have C$5.134M of registered fund and NPC holdings at the snapshot. Those holders receive exactly the same par repayment as under the normal path; refresh the register so trades before maturity do not omit anyone. The CAD pool receives C$420.816B cash at par instead of 48-turn replacement bonds. It gives up the replacement coupon stream (C$45.238B/year at 10.75%) and receives investable cash immediately at maturity. That is a change in reinvestment exposure, not a haircut. Keep all other Canadian issues and every other country on the normal path.

Sign-off requested: the exact two issues, full contractual cash redemption at T708 (not before), Cabinet treasury funding, no new coupon or replacement on those two, and zero haircut or retroactive change. An implementation must use the existing funded maturity settlement and payout journal, not a one-off balance or budget edit. Verify a fresh idle-turn quote, the active world and treasury, payees and frozen claims, the cash outflow cap and any operating commitments before enabling it. Refuse on stale identities, insufficient cash or an already frozen disposition, and leave standard settlement intact; don't change a completed maturity to catch up. Require balanced treasury debits and holder credits, idempotent retry, no second Cabinet cash charge, and reconciliation of the bond stock and both budget/treasury principal views. Signing off on these terms is not authority to write to production; a later implementation or live action needs its own review and approval path.
