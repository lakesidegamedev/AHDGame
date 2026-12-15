# Can smaller producers win repeat business?

**Breaking a price tie could cost a small supplier its entire order.** Two small firms each offered six units at 2.00 beside a much larger seller asking 1.98. A buyer requested 50,000 units. The small seller sold 2.80 units at 2.00, zero at 1.99 and 3.00 at 1.98. The game used to discard each small price level separately. The draft limits how much it can discard across all the expensive offers combined. At 1.99 the seller now sells 2.90 units. The buyer still receives 50,000. The other small firm at 2.00 loses its share in this example.

At half demand across 497 markets, the fix gave 89 previously unsold group and product combinations a sale. Four belonged to small or midsize player groups. No previously selling group lost all its sales in a market in this comparison. Buyers spent 8,090 more out of 87.54 billion in market currency. This fixes a pricing problem. It has little effect on concentration.

## Do the sales last?

The earlier test found 34 small or midsize cases that gained a sale when cheaper suppliers stayed eligible. We followed those same cases through 12 simulated rounds using the quantity sold and cash paid on turn 657 as the order and budget in each market.

| Player groups | Earlier gains | Sold in at least 6 rounds | Sold in all 12 |
| ------------- | ------------: | ------------------------: | -------------: |
| Small         |            16 |                        13 |             12 |
| Midsize       |            18 |                        15 |             15 |

One case means one ownership group offering one product in one region. The 28 cases with repeat sales belonged to 16 groups. Fourteen earned an operating profit across the sites included. These are controlled purchases. They cannot establish whether the same customer came back in the live game.

**A blanket price cut is risky.** We lowered one group's price by 5% at a time in each of 735 small and midsize cases. Volume rose in 254 and fell in none. Revenue rose in 158, fell in 476 and was effectively unchanged in 101. Of 101 cases with no sales before the cut, only three made a sale. Automatic pricing is unchanged.

## Who gets the extra business?

The size trials below run offline. Both use a group's share of prior world revenue, counting subsidiaries together. The adjustment begins at 0.5%. Once the group reaches the upper threshold, the game divides its usual order weight by 1.10. The change is gradual between those points.

| Change in operating profit over 12 rounds | Full adjustment at 5% | Full adjustment at 1% |
| ----------------------------------------- | --------------------: | --------------------: |
| Small player groups                       |                +1.22M |                +1.42M |
| Midsize player groups                     |               +18.73M |               +21.60M |
| Four largest groups                       |              −173.58M |               −20.89M |
| Other large player groups                 |              +148.06M |               −14.24M |
| Remaining groups                          |                +4.19M |               +10.09M |
| Change in buyer spending                  |                −1.39M |                −2.02M |

**The 1% trial is the better candidate for a wider simulation.** It raised operating profit for 26 of 41 small groups and 19 of 20 midsize groups. None lost more than a cent. The median small group gained only 15.03 over 12 rounds, with one group taking 64% of small-group gains. No additional small or midsize group became profitable. Neither version improved the number of these groups making repeat sales. Giving less weight to excess stock alone increased the four largest groups' combined profit by 6.97M.

### Evidence and limits

- The replay used 12,461 positive offers in 497 markets where a top-four group and at least one rival competed. Match each turn 657 product to its saved offer by site and product. Use the selling account, country and region on that receipt. Two ownership entries in freight differ from the earlier site snapshot. All 497 starting quantities match.
- Use `replaySellerOrders` with the posted prices, production, internal deliveries and opening stock from offered units less new output. Reserve own use first. Carry forward unsold stock after the game's normal spoilage. Orders are capped at the highest starting price. Fifteen markets had no paid demand. The half-demand comparison instead uses one round, no reservations, and the same funded order as the earlier trial below.
- For the size experiments, compare the corrected draft to `competitionPreferences` with strength 0.1, policy `reduceLarge` and upper shares 0.05 or 0.01. For the stock comparison, use the fraction of a group's initial available supply above the buyer's full order in place of its size adjustment. Preserve the same quantity and budget for each comparison.
- Use `replayOperatingResults` to replace the affected product revenue on each site's operating statement once. Keep other revenue and costs fixed. Differences below one cent count as unchanged. Excluding all 43 markets where a site ran short of its own planned use left 44 smaller groups ahead and none behind in the 1% trial. The trial does not simulate changes to production, contracts, routes, financing, stock write-downs or rival price responses.

## Earlier one-order trials

These results use the first cheaper-offer correction at commit `fcd62e4d3f`. The current draft also fixes the broken tie described above. Size adjustments, operating cost discounts and credits remain offline experiments. Players need no new controls.

## What happens when a rival keeps building?

One buyer wants 50 units. A specialist offers 10 and a large rival expands from 90 to 320 over 24 controlled rounds. Both quote 2 initially. Each round starts with fresh supply and an unchanged budget. The test uses the game's stage 1 seller preference curve, which weighs both price and available units. This setting was recorded on turn 655.

| Specialist units sold                      | First round at 2 | First round at 1.99 | Last round at 2 | Last round at 1.99 |
| ------------------------------------------ | ---------------: | ------------------: | --------------: | -----------------: |
| Existing price curve                       |             5.00 |                5.16 |            1.52 |               1.57 |
| Extra share only at equal prices           |             7.00 |                5.16 |            3.86 |               1.57 |
| Gradually reduce the large seller's weight |             5.45 |                5.62 |            1.66 |               1.72 |

**Drop the exact-tie bonus.** It made a small price cut cost the specialist sales in all 24 rounds. The gradual rule kept the incentive to compete on price. Both sellers still had to supply every unit sold. The test does not model whether the specialist can afford a lower price.

## Which groups gain market share?

In 497 regional product markets, we tested the same hypothetical purchase against saved turn 657 prices and quantities. A market counts as a gain if the indicated player-led size band won a larger share of the order. Results are counts of markets, not companies. Each market has equal weight in the average.

| Trial                          | Small groups gained / lost / unchanged, 198 markets | Midsize groups gained / lost / unchanged, 254 markets | Average change for the four largest groups, 497 markets |
| ------------------------------ | --------------------------------------------------: | ----------------------------------------------------: | ------------------------------------------------------: |
| Raise small suppliers' weight  |                                       127 / 11 / 60 |                                          92 / 94 / 68 |                                 −0.33 percentage points |
| Reduce large suppliers' weight |                                        132 / 4 / 62 |                                          171 / 9 / 74 |                                 −0.39 percentage points |

Reducing large suppliers' weight increased the average midsize share by 0.11 percentage points. Boosting smaller suppliers reduced it by 0.03 points. With the reduction, the total buyer bill changed by −0.0021%, although a single market could cost up to 0.43% more. These are controlled comparisons, not observed changes in player income.

To reproduce, group positive offers by country, region and product. Of 504 markets with both a top-four group and a rival, omit seven with nonpositive quotes. Use one unrestricted, fully funded buyer per market requesting half the offered units with a price limit at the highest quote. Run the normal fair-share order with price sensitivity 7. For each alternative use `competitionPreferences` with strength 0.1. Multiply existing preferences by 1 plus 0.1 times the challenger weight, or divide by 1 plus 0.1 times the large group weight. Treat changes below 0.000001 percentage points as unchanged. This isolates buyer choice without the original buyers' route and contract restrictions.

## Did any small suppliers lose their whole order?

Yes. The gradual rule on its own split sellers at one price into groups with different weights. The game skips very small shares when other suppliers can fill the order. The new split put some sellers below that cutoff. Four small and 12 midsize player-led group and market combinations went from a sale to zero at half demand. These were nine distinct ownership groups.

In a test with 100,000 units offered at the same price, a supplier offering one unit originally sold 0.50. Lowering its rival's weight entitled it to about 0.55, but the cutoff was five units. It sold zero. Counting both offers together for the cutoff kept the small sale. The price and quantity split still used the normal weights.

We reran all 497 markets with this change. Each cell below counts markets where the indicated player-led firms gained, lost or kept the same share. The comparison is against the original market without size adjustments.

| Share of supply requested | Small groups gained / lost / unchanged | Midsize groups gained / lost / unchanged |  Average midsize change | Total buyer bill change |
| ------------------------- | -------------------------------------: | ---------------------------------------: | ----------------------: | ----------------------: |
| 25%                       |                           146 / 0 / 52 |                             205 / 0 / 49 | +0.13 percentage points |                −0.0021% |
| 50%                       |                           135 / 0 / 63 |                             179 / 0 / 75 | +0.11 percentage points |                −0.0020% |
| 90%                       |                           104 / 0 / 94 |                            145 / 0 / 109 | +0.05 percentage points |                +0.0004% |

**Keeping a sale and winning a first sale are different problems.** At half demand all 16 lost sales returned. Among the 735 small and midsize group and market combinations, 93 originally sold nothing. Only one of those 93 gained a sale. The four largest groups lost an average 0.39 percentage points of share. A single buyer could still pay up to 0.43% more. These tests use one hypothetical order per market. They cannot explain why a particular historical order went unfilled.

## Can a tiny supplier win business by cutting its price?

In the one-unit example, a price cut from 2 to 1.99 dropped sales from 0.50 to zero under the existing rules. The lower price put the seller in a separate group below the cutoff. The shared cutoff alone also lost that sale. We tried keeping any cheaper offer in the calculation whenever a higher price cleared the cutoff. With the gradual size adjustment the price cut then raised sales from 0.55 to 0.57.

At half demand, 16 of 45 unsold small cases and 18 of 48 unsold midsize cases gained a sale across 19 distinct player-led groups. **The same 34 gained a sale with or without the size adjustment.** With both changes, the median new sale was 1,728 in market currency. Four were worth less than one. The total was 267,496 out of 87.54 billion in baseline purchases. A sale here is one group selling in one regional product market in the experiment. It does not establish that a new company could turn a profit.

| Half of supply requested            | Small markets gained / lost | Midsize markets gained / lost | Mean midsize share change | Mean top four share change |
| ----------------------------------- | --------------------------: | ----------------------------: | ------------------------: | -------------------------: |
| Keep cheaper offers                 |                     16 / 20 |                       19 / 25 | +0.0002 percentage points |  −0.0015 percentage points |
| Also reduce large suppliers' weight |                     144 / 2 |                       188 / 4 | +0.1124 percentage points |  −0.3959 percentage points |

At 25% demand the combined change gave 31 of 99 unsold cases a sale. At 90% it reached 46 of 89. At half demand the overall buyer bill fell 0.0029%, while a single market could still cost 0.43% more. No small or midsize group lost its entire sale in those three runs. Some received smaller orders. Carry the cheaper-offer rule forward as a separate test. Check the extra trades, turn time and profits after costs before adopting either change.

### Reproducing the comparison

Use the original settlement at commit `7a2e5195c0` for the baseline. Its `keepPricesForTrial` helper provides the same-price comparison. In an isolated copy, use `keepPricesForTrial(live, groups, units, cutoff, "samePrice")` for the retained indices in `allocatePreferenceGroups`. Use the settlement at commit `fcd62e4d3f` for the first cheaper-offer test. Keep supply and budget limits in every run and treat quantities below 0.000000001 as zero for the entry counts. That revision matched all 11,658 ownership group and market combinations at each demand level, with and without size weights, against the saved cheaper-offer trial. Historical buyers can have different route restrictions, brand preferences and stock available at the time of sale.

## Who would save money from specialization?

A flat specialist discount would mostly benefit large groups. Six large player-led groups would take **98.5%** of the savings in the turn 657 sample. A conglomerate can own a subsidiary that operates in only one industry.

| Trial                               | Total cost savings | Small player-led groups | Midsize player-led groups | Large player-led groups |
| ----------------------------------- | -----------------: | ----------------------: | ------------------------: | ----------------------: |
| Apply to every eligible specialist  |       3,541,979.76 |                9,951.05 |                         0 |            3,490,031.99 |
| Reduce the discount with group size |          50,800.60 |                9,951.05 |                         0 |                       0 |

Totals include other eligible groups. Both tests reached 14 small player-led groups and no midsize ones. The second version removes the advantage of splitting up a large group, but it does little for midsize firms. Keep both versions off. Neither creates a cash payment.

For this comparison only, use active sites and subtract idle upkeep from paid non-wage operating costs at each site, with a floor of zero. Pass these costs to `replayCompetition`. Count a single-industry firm's costs in proportion to output sold outside its ownership group. The 12% saving cannot exceed 2% of qualifying sales, with household and government sales protected and business purchases deducted from business sales. Require a positive historical revenue share. The second trial multiplies savings by the same small-company weight used for order allocation. Report the two alternatives separately from the credits below.

## Why a tie bonus looked promising at first

Only compare suppliers that already sold to the same buyer on the same order, in the same seller region, at the same price. Leave named agreements, internal purchases, grid routes, spillover and partially released reservations alone. Never promise more than the unsold stock left after existing deliveries.

| Change in sales per turn                             | Small player-led groups | Midsize player-led groups | Four largest groups |
| ---------------------------------------------------- | ----------------------: | ------------------------: | ------------------: |
| Move 10% of the way toward equal shares              |                +606,768 |                  −249,600 |          −4,023,032 |
| Only move orders from large groups to smaller groups |                +518,210 |                +1,583,395 |         −10,804,375 |

The first rule helped 15 small and 11 midsize groups, but cost 10 small and seven midsize groups sales. A small company can be the leading local seller. Equal shares can move its customers to a national chain.

The second rule helped 14 of 49 small and 12 of 20 midsize player-led groups. Four of the 49 had no positive revenue in the reference window and were ineligible for this version. None in either band lost sales. **Non-player CEOs received 85% of the 14.09 million shifted.** Median gains for the player-led groups that gained more than a cent were 0.26% of reported revenue for small groups and 0.026% for midsize groups. Extra sales are not profit. These estimates hold costs and subsequent behavior fixed. New entrants without an existing sale receive no order in this replay.

### Would this help a new supplier make its first sale?

Of 45 small and 20 midsize player-led groups offering products, 44 and 20 respectively recorded a sale. Individual products tell a different story. Counting each group's products once, 129 of 512 had offers but no recorded sale. Internal deliveries or rounding accounted for 90 of those. Among the remaining 39, only one had another group reporting a sale in the same region at the same asking price. Matching asks alone cannot prove both sellers could supply the same buyer.

Of the other 38, 19 asked less than at least one local seller with sales, 11 asked more than every local seller with sales, and eight had no comparison. In six of the 19 cheaper cases the higher paid price appeared only on orders with a named supplier or contract price. The other 13 need a closer look at delivery eligibility, available stock and ordering. The price comparison alone cannot establish a matching error.

## Three uses for the same money

This separate experiment protects the first 10% of revenue as profit and reserves two payrolls in cash. Large groups contribute up to 0.1% of remaining profit. Unused money stays with contributors. Each group can receive at most 10% of the pool. Ten groups would contribute 5,189,372.20 in total. The four largest account for 78.4% of it. One of those four recorded a loss and pays nothing.

| Credit basis                          | Small player-led groups | Midsize player-led groups | Other recipients |
| ------------------------------------- | ----------------------: | ------------------------: | ---------------: |
| Outside sales                         |              640,478.12 |              2,336,636.88 |     2,212,257.20 |
| Paid wages                            |              598,198.62 |              2,429,485.14 |     2,161,688.44 |
| Outside sales with a specialist bonus |              645,945.92 |              2,333,623.14 |     2,209,803.14 |

All three reached 37 small and 16 midsize player-led groups. None covered the entire loss of a loss-making small player-led group. Limiting support to specialists alone would allow only 1,010.90 to be distributed under these caps. Adding the bonus to sales instead leaves diversified firms eligible.

**The definition of a sale mattered more for reach.** Gross sales reached 39 small groups. Subtracting all outside purchases reached 34. Protecting household and government sales while subtracting purchases from business sales reached 37. The table uses this last approach. It cancels an equal-value business trading loop in isolation. Genuine input-heavy firms can still lose out. Timing trades across turns, moving reported profit or mixing real and circular sales remain open risks.

## How to reproduce the comparison

Run the synthetic checks with `npx vitest run competitionTrial.test.ts competitionReplay.test.ts equalPriceReplay.test.ts repeatSalesReplay.test.ts`. For an archived turn, use the following inputs. The repository excludes private company records.

1. Resolve corporate voting control and common direct majority character owners with `competitionGroupIds`. Consolidate the same ownership groups across the reference window. Normalize history amounts using each row's saved exchange rate. The saved comparison matched 1,791 companies to 1,690 groups.
2. Use group revenue over turns 643 through 654 as a fixed share of world revenue. Small is below 0.01%, midsize is 0.01% to below 0.5%. The four largest are ranked by turn 657 revenue. The order trial supplies positive historical shares only. The challenger weight tapers logarithmically from full at 0.01% to zero at 0.5%. The large group weight rises linearly from zero at 0.5% to full at 5%.
3. Pass the settled producer receipt, ownership map, per-offer unsold units from the corresponding producer products and 0.1 to `replayEqualPrices`. Include the share map for the targeted version. It caps the movement on both sides and preserves buyer spend. Count released stock only once. The result replays observed trades in receipt order. It does not recalculate freight, dispatch, finance or later turns. Suppliers share a region with each other. A buyer can be elsewhere.
4. For `replayCompetition`, use one financial row per group and one company row per member. The snapshot uses recorded income after payouts as an earnings proxy, liquid capital as a cash ceiling, paid producer wages for the current turn and the median group wage bill over the reference window. Wage bills can include arrears. Verify pre-payout earnings and spendable cash before considering real payments. State, vacant and suspended roots and groups without positive prior or current revenue are excluded from the credit trial.
5. The sales ceiling is 2% of qualifying revenue. Payroll uses 6% of the least of paid wages, 125% of typical wages and 30% of qualifying revenue. The specialist supplement uses the existing 12% cost rate on a single-industry firm's paid running costs, scaled by the share of offered output sold outside its group and capped at the sales ceiling. Realized average prices weight unlike products. The margin weight fades from full at 10% to zero at 50%. All three alternatives use the same affordable budget within each sales definition and reconcile to the cent.

Of 90.413 billion in paid orders, 5.58 million (0.0062%) lacked seller attribution in the replay. No unassigned sale earns a credit. The discrepancy on company purchases was below one cent. Related sales of 2.595 billion were excluded. Investment and background purchases do not qualify as customer sales. The snapshot establishes neither repeated wins nor long-term survival. Compare those outcomes over multiple saved turns before considering a rollout.

## What happens when prices and supply change?

We compared the same 1% group trial with ordinary matching for 12 rounds. We cycled order sizes and budgets through 80%, 100% and 120% of the recorded values. Each site cycled its ask by up to 5%, varied output by up to 10% and missed one round of deliveries. Stock aged normally. We excluded 266 of the 497 markets because suppliers could no longer meet their own production needs in at least one of the trials.

| Player groups in the remaining 231 markets | Groups | Earned more | Earned less | Became profitable |
| ------------------------------------------ | -----: | ----------: | ----------: | ----------------: |
| Small                                      |     34 |          30 |           0 |                 0 |
| Midsize                                    |     20 |          18 |           0 |                 0 |
| Four largest                               |      4 |           0 |           4 |                 0 |

Differences under one cent count as unchanged. Other large companies and computer-run firms are omitted from this table. No additional small or midsize group made its first sale in a market. The change shifts sales to established sellers. The comparison holds operating bills fixed, so it cannot establish a lasting benefit after input costs change.

The credit comparison can now net business purchases against sales across consecutive turns, while retaining household and government receipts. In a controlled case an extra 800 of sales followed by 800 of purchases left the same qualifying 200 in final sales each turn. The test catches swaps within the window. Deals spread across separate windows, different transfer prices, underreported profit and the treatment of costly capital equipment still need independent review. No credit or size adjustment is enabled.
