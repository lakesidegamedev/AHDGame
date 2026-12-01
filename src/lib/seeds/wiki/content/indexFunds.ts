export const indexFundsContent = `# Index Funds

You want exposure to a whole market without picking shares one at a time, or you want a big enough stake in a fund to decide how it votes at a company. Either way you buy **units** in an index fund: a rule-based basket of shares and bonds that rebalances as companies enter and leave the index, whose price per unit moves with the basket, with part of the dividends paid out to you. A fund that holds a big slice of a corporation also holds real votes in it, so funds matter for corporate control as well as for investing.

Most funds are run by the game: a Top 25 and a Top 50 fund for each country, a Global Top 50, a global fund for each industry, and bond funds (one government bond fund per country plus four global ones). A player's corporation can also run a **sponsored fund** that charges a fee (see below).

## What a unit is worth

A fund's price per unit is its **net asset value (NAV)**: everything the fund owns (cash, shares, bonds and cash set aside for open buy orders) divided by the units outstanding. A brand new fund starts at 100 per unit. NAV updates once per turn, so there is no price to chase between turns. Share prices and dividends from the [Stock Market](/wiki/stock-market) set the fund's NAV and income, and bond prices and defaults move the value of its reserve (see [Corporate Bonds](/wiki/corporate-bonds)). Policy rates move the price of the sovereign bonds in the reserve ([Central Banks](/wiki/central-banks)).

There is no active management. The fund follows its basket. An equity fund keeps at most 75% of its backing in shares and at least 25% in a reserve of bonds and cash; a bond fund holds no shares at all.

| Item | Value |
| --- | --- |
| Starting NAV of a new fund | 100 per unit |
| Dividends kept in the fund | 75% |
| Dividends paid to unit holders | 25% |
| Maximum share of a fund in equities | 75% |
| Minimum share in bond and cash reserve | 25% |
| Free float needed for entry | at least 10% of shares in public hands |
| Free float needed to stay listed | at least 7.5% of shares in public hands |
| Size needed to be listed | at least 5% of the median candidate's market value |
| Failed checks before a listed corporation is dropped | 3 in a row |
| Votes needed to direct a fund | 50% of its units |
| Sponsored fund charter fee | ₳2,500,000 (not refunded) |
| Sponsored fund seed capital | at least ₳10,000,000 |
| Sponsored fund yearly fee | 0.10% to 2.00% of assets |
| Sponsor fee stops below this backing level | 90% |
| Listing petition: turns to a decision | 12 |
| Listing petition: waiver length | 48 turns |
| Wind-up grace before forced selling | 24 turns |

The ₳ amounts are set in the game's base currency and shown to you in your local currency at the current exchange rate.

## Buying in and getting paid

Open the Stock Market for a country and choose a fund. Its page shows NAV, what it holds, its financials and, for sponsored funds, the fee. Use the Subscribe and Withdraw buttons on the fund page. You need enough cash to subscribe, and enough units to withdraw.

![Index fund page showing NAV per unit, assets under management, holders, backing ratio and the Buy fund units button](/wiki-images/screens/index-funds-fund-page.webp)

Subscribing turns your cash into units at the current NAV. **Redeeming** (withdrawing) turns units back into cash at the current NAV. There is no lock-up and no maturity date. If the fund is short of cash it sells holdings to pay you, and you keep your share of the fund until you are paid.

When the shares in the basket pay dividends, 75% stays in the fund and raises NAV. The other 25% is paid straight to unit holders as cash. You get steady income and compounding in one product, so a fund suits you if you want income as well as growth. Those dividends count as taxable income, the same as dividends from shares you own directly (see [National Budget](/wiki/national-budget)). Fund units count toward your net worth at the quoted NAV, so moving cash into a fund changes what you hold, not what you are worth.

Say a fund holds ₳12,000,000 of assets and has 120,000 units, so NAV is 100. You subscribe ₳5,000 and receive 50 units. The fund's shares pay ₳60,000 in dividends. ₳45,000 (75%) stays in the fund, so NAV rises to 12,045,000 / 120,000 = 100.375, and your 50 units are now worth ₳5,018.75. The other ₳15,000 (25%) goes to unit holders, which is 0.125 per unit. You receive 50 x 0.125 = ₳6.25 in cash, which is taxable income.

If this were a sponsored fund with a 1.00% fee, the sponsor would take 12,000,000 x 1% / 48 = ₳2,500 from the fund each turn (48 turns make a game year). On your ₳5,000 that is a cost of about ₳50 a year. Compare the fee on sponsored funds before you pick one, because it comes out of your return every turn.

\`\`\`wiki-chart
index-fund-reinvest-vs-direct
\`\`\`

A country fund tracks that country's largest companies, an industry fund tracks one industry worldwide, the Global Top 50 spreads across countries, and a bond fund holds government or corporate bonds of a set credit grade. Pension schemes also buy broad fund units, adding demand and a long-term holder, and the market value of fund units a scheme holds raises or lowers its funding ratio (see [Pensions](/wiki/pensions)).

## Voting the fund's shares

A fund has no opinion of its own, so a rule decides where its votes go. A fund's votes can decide shareholder votes in [Corporations](/wiki/corporations).

![Decision tree for how a fund votes: a holder with at least half the units directs it, otherwise it follows the majority cast by others, otherwise it abstains.](/wiki-images/diagrams/index-funds-fund-vote-rule.svg)

- **Directed.** A unit holder with at least half the fund's units controls it. The fund votes the way that holder instructs on each shareholder vote. You give the instruction on the vote itself and can change or withdraw it while the vote is open. Buying units is therefore a route to corporate influence, not only exposure.
- **Undirected.** With nobody in control, the fund votes with the majority actually cast by everyone else. A passive fund follows the owners rather than overruling them.
- **Abstaining.** With no controller and no majority to follow, including a tie, the fund sits the vote out and its shares are removed from the count. Without this, a company dominated by funds could end up unable to decide anything.

Control is checked when the vote resolves, not when you give the instruction. If you sell below half the units before the vote closes, your instruction lapses. It does not pass to whoever bought the units.

## Getting into the index

Being in an index means a large, automatic buyer starts absorbing your shares, so it has to be earned. Inclusion brings steady buying of a company's shares on the [Stock Market](/wiki/stock-market), and removal brings selling. A corporation qualifies when it clears all three bars:

| Standard | Requirement |
| --- | --- |
| Free float | At least 10% for new candidates and 7.5% for companies the fund already holds or targets |
| Size | At least 5% of the median market value of the index's full candidate pool |
| Solvency | Negative liquid capital may be no more than 1% of market value. With no market value, any negative liquid capital fails. |

![Lifecycle of an index constituent: listed after clearing float, size and solvency, dropped after three misses in a row, or kept by a petition waiver from the index committee.](/wiki-images/diagrams/index-funds-listing-lifecycle.svg)

**Size is relative.** A fixed money amount would mean nothing in a modern world and would be impossible in 1953, when the whole economy is smaller. Measuring against the median candidate means the same thing in every era: not a rounding error next to your peers. It is measured against the corporations competing for that index, so a small country's fund judges you against that country's market.

**Dropping is slow.** A listed corporation must fail for three observations in a row before it is removed. Otherwise ordinary price noise around the bar would push the same company in and out, and holders would pay trading costs both ways. A corporation that recovers for one observation resets its count. A corporation that has never qualified is held to the bar at once. When the grace runs out, the fund sells the position and records which standard was missed.

**Missing float data.** The float check passes when no public float has been recorded. The other listing rules still apply.

### Petitioning the index committee

A corporation that misses the free float or size bar can petition its country's index committee to be admitted anyway. The committee is the same cabinet seat that rules on merger review (see [Corporate Mergers & Acquisitions](/wiki/corporate-mergers)), so the officeholder who decides whether two firms may merge also decides who belongs in the national index. A country whose era has no such seat has no committee and no waivers; listing petitions only exist where the seat does.

- **Solvency cannot be waived.** No one can wave an insolvent corporation into an index, because fund holders would pay for the favour.
- **Cost.** Petitioning is lobbying and costs corporate cash. The money is paid on filing and never returned, whatever the answer. If a player holds the seat, the money goes to them personally and the record is public. If the seat is vacant or held by a computer-run official, the money goes to the treasury.
- **Who decides.** A player in the seat rules directly. Otherwise a fixed rule decides after 12 turns. It grants the petition only if the contribution is at least 2% of the corporation's market value (never less than ₳250,000) and the shortfall is not too large: you must reach at least half of each waivable requirement you missed. Automatic decisions use the entry standard even when a fund already holds the stock.
- **A waiver is a licence.** It lasts 48 turns. A corporation that never fixes the underlying problem must ask again, in front of whoever holds the seat by then.

Suppose a new candidate worth ₳80,000,000 passes the size and solvency checks and has a free float of 6%. That is 60% of the 10% entry standard. A contribution of at least ₳1,600,000 (2% of its market value) meets the automatic waiver rule. At 4% float it reaches only 40%, too low for an automatic waiver.

## Running a sponsored fund

A **sponsored fund** is one a player's corporation charters and runs as a business. Only a corporation with a financial sector can sponsor one. A sponsor earns fee revenue, which counts in [Corporations](/wiki/corporations).

- **Start-up cost.** A ₳2,500,000 charter fee, paid to the sponsor's national treasury and never refunded, plus at least ₳10,000,000 of seed capital paid into the fund.
- **Choices.** A name and ticker, a mandate and a fee. The mandate is a scope (one country, or global) and a kind (broad, or a single industry). An ordinary financial corporation cannot hand-pick the holdings, because a fund whose sponsor picks the basket is not an index fund. A bank with an active investment or universal charter is the exception: it runs a picked-stock fund of named companies in its home country, with 25% held in cash and at most 15% in any one company.
- **How the sponsor earns.** A yearly fee of 0.10% to 2.00% of assets, taken from fund cash a slice each turn and paid to the corporation as revenue. The sponsor holds no special stake in the fund's returns beyond its seed units (funds chartered under the older rules keep a residual seed claim instead), so the way to profit is to attract holders and keep them.
- **When the fee stops.** Automatically, if the fund's backing falls below 90%, or if the fund is winding up. The fee is never taken by forcing a sale. If the fund has no spare cash, the sponsor is not paid that turn.
- **Winding up.** The sponsor's CEO can close a fund, but not instantly. The fund stops buying and stops charging, then sells its holdings, bonds included, over the following turns. Once everything is cash, every unit holder is paid out at the final value, which is what the portfolio actually sold for rather than the last quoted NAV. The sponsor's seed buys ordinary units, so it is paid out alongside everyone else's at the same final value. Only funds chartered under the older rules keep a residual seed that is repaid last.

\`\`\`wiki-chart
index-fund-expense-ratio-drag
\`\`\`

If you hold units in a fund that is winding up, you do not need to do anything: you are paid out automatically. You can also withdraw earlier at the quoted NAV.

In a world where fund trading has not opened yet, you can browse funds but the Subscribe and Withdraw buttons are unavailable, and the fund page says so. Last checked 2026-10-29, version 1.18.0. Exact rules: [Stock Market (design)](https://docs.lakesidegames.net/design/stock-market.html). See also: [Glossary](/wiki/glossary)
`;
