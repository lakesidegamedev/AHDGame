export const marketSystemGuideContent = `# Market System: A Player's Guide

Your sector produced the same amount this turn and earned less. The reason is almost always the **market system**: the set of rules that decide how much money your corporations actually make from what they produce. It builds on the raw [Commodities](/wiki/commodities) market, and it's what ties your day-to-day pricing and investment decisions to your [share price](/wiki/stock-market). This page is the *why* and the *what do I do*; for the formulas and constants, the [Commodities reference](/wiki/commodities#market-tiers-clearing-and-capital) has them.

## From a revenue number to earned revenue

Older versions of the game paid your corporation a revenue number based mostly on market share and margins. The market system makes that revenue **earned**: prices react to scarcity, your goods have to find real buyers, and the capacity you build is a durable asset that shows up in your valuation.

It is organized in **tiers**. Current worlds run at **plants**, with the entire ladder active; older worlds may sit on an earlier tier, and a step back by [Market Safeguards](/wiki/market-safeguards) moves the world to an earlier market model. Each tier adds one more layer of realism and usually one more panel on your sector's detail page.

| Tier | What it does | What you see |
| --- | --- | --- |
| **Off** | Legacy behaviour: revenue from share and margins. | Nothing new. |
| **Realization** | Scarce goods pay a top-line premium; gluts bleed revenue. | Higher/lower sector revenue as prices move. |
| **Ledger** | Book-keeping groundwork for the tiers below (no new player action). | Mostly behind the scenes. |
| **Clearing** | Your output must actually sell: cheapest sellers clear first. | A **&ldquo;% sold last turn&rdquo;** badge and **pricing** controls. |
| **Capital** | Your growth budget builds owned **capacity**; output is gated by it. | A **Capital panel** with a per-unit economics breakdown. |
| **Plants** | Your sectors **are** their plants. Revenue is derived from what those plants make and sell, and the nameplate stops growing on its own. | Build orders and a capacity figure that only moves when you build. |

You do not choose the tier. Your job is to understand each layer so you can price and invest well under the tier your world runs.

## When scarcity pays

Every commodity has a price that moves each turn based on how much of it corporations produce (supply) versus how much they consume (demand). Scarcity pushes prices up; a glut pushes them down. The full mechanic (the 28 commodities, the curves, the three-tier blend) lives in Commodities. Copper is merged into rare earth; it is not a separate commodity. The market system is what turns those prices into your revenue.

The first economic tier is **price realization**. Instead of only nudging your margin percentage, commodity prices now **scale your top-line revenue**:

\`\`\`
factor = clamp((price / basePrice) ^ 0.5, 0.7, 2.0)
realizedRevenue = baseRevenue × factor
\`\`\`

| Market condition | Realization factor |
| --- | --- |
| Balanced (price = base) | 1.0× |
| Mild shortage (2× price) | ~1.41× |
| Big shortage (4× price or more) | up to 2.0× (capped) |
| Oversupply (0.5× price) | ~0.71× |
| Deep glut | down to 0.7× (floored) |

It's **bounded and damped** on purpose: realization alone moves your revenue at most **-30% / +100%** in a turn, and it uses last turn's prices so it can't oscillate wildly. The takeaway: **producing something scarce is now genuinely rewarding**, and dumping into a glut genuinely hurts. See [Price Realization](/wiki/commodities#price-realization) for the details, and chase scarce commodities: watch Commodities prices and shift toward tight markets.

## Setting your prices

Once **clearing** is on, revenue is no longer handed to you: your output competes for real buyers. Each turn, demand fills the **cheapest sellers first**. Your realized revenue scales with the fraction of your output that actually sold (your **&ldquo;% sold last turn&rdquo;**). Check it each turn and adjust: unsold stock is lost revenue.

Every site prices the same way. You set it for the whole company or for one good on the **CEO Desk**, or for one site on its Pricing panel:

| Setting | What it does | The two ends |
| --- | --- | --- |
| **Target** | Where your price sits against the market price, which it follows each turn. | Profit: up to double the market price, with few buyers. Market share: down to half the market price, selling first. |
| **Never sell for less than** | A lowest price, based on what the last run cost to make. | Any price, or cost plus up to 100%. |
| **Tolerance for unsold stock** | How much can pile up before your price is cut. | Hold firm: never cut. Sell goods: cut as soon as some is left over. |
| **Tolerance for input costs** | How much you pay when inputs are dear or short. | Protect margins: skip inputs that take over half the sale price, so plants may slow down. Keep plants running: pay up to 5 times the market price, even at a loss. |

Left alone, a site sells at the market price, cuts once a turn of sales is left over, and pays a bit over the market price for short inputs. That does fine without attention.

In a shortage, everyone sells out and a higher target pays. In a glut, the cheap sellers clear and the dear ones are left holding unsold output, which drags down their revenue, valuation, and share price.

Whatever you pick, the asking price settles over a few turns. When one price sells out and a higher one does not, the next price lands halfway between them, and the gap keeps halving until the price holds at the best level buyers will pay. If the market moves, the price starts searching again.

A site that supplies your other sites can show a loss because it hands its goods over for free. The CEO Desk shows what those goods are worth to the company beside the site's own profit.

\`\`\`clearing-posture
\`\`\`

There's also a physical limit: **input throughput can gate output**. If you can't get enough of the inputs your sector consumes, you physically can't produce (and therefore can't sell) at full tilt, no matter how you price.

![The Commodities / throughput panel showing input availability gating output](/images/wiki/market/throughput-panel.png)

*(screenshot from the live Commodities / throughput panel)*

### Who gets served first

Demand is filled in this order each turn: **contracted** volume from [Supply Agreements](/wiki/supply-agreements) first, then the **loyal slice**, a 40% share of each market shared out among sellers in proportion to their [Brand Loyalty](/wiki/brand-loyalty), then **cheapest-first** for the rest. A steady, reliable seller keeps part of its sales even when a rival undercuts, and your price target and fill rate are the loyalty inputs.

## Capacity you own and maintain

Under the **capital** tier, your **growth budget becomes investment**. That investment builds productive **capacity**: a durable asset your company owns. The loop:

\`\`\`capital-loop
\`\`\`

Three things to internalise:

- **Capacity gates output.** You can only produce (and sell) up to what your capacity supports. Want more output? Invest to build more capacity.
- **Depreciation erodes idle capacity.** Capacity depreciates slowly every turn. A sector that stops investing gradually loses capacity, so reinvestment isn't optional if you want to hold your position. Keep the growth budget high enough to at least offset depreciation, more if you want to grow output.
- **Unit economics are visible.** The sector page shows a full per-unit breakdown, **price - labour - inputs - capital charge = unit profit**, so you can see the true economics of each unit, including the cost of the capacity it was built on.

![The Capital panel showing capacity, depreciation, and the per-unit price minus labour minus inputs minus capital-charge breakdown](/images/wiki/market/capital-panel.png)

*(screenshot from the live Capital panel)*

## Your sectors are their plants

The **plants** tier is the end of the road, and it closes the last gap between what you own and what you earn. Under capital, capacity gated your output but a sector still carried a nameplate revenue number that grew on its own. Under plants that number is **derived**: it is the capacity you own, priced at what your output mix sells for. Nothing else feeds it. What your plants earn follows the clearing and realization rules above; see [Running a Corporation under the Plants System](/wiki/plants-corp-guide).

Four consequences follow, and they change how you play:

- **Output grows only when capacity does.** There is no passive revenue growth to lean on, and capacity slowly depreciates if you do nothing. If you want a bigger sector next year, you have to commission plant this year and wait for it to arrive. A sector you stop funding is a sector you are slowly closing.
- **Growth can run on its own.** On the CEO Desk you can set a share of revenue for automatic expansion, and choose whether it goes to your most profitable sites or to the largest shortages, counted in money and units rather than ratios. It saves up, orders plants at sites you already own, and stops while the company cannot afford them. AI-run companies expand by the same rule.
- **Entering a market is a build.** Founding a sector charges an era-scaled entry fee *and* a starter build of one facility, and that facility sits in a build queue before it produces anything. A brand-new sector earns nothing on its first turn.
- **Taking share moves plant.** There is no unowned market to buy a slice of. An attack on a rival is a sector split: your marketing strength against theirs sets how many of their plants are at stake (1% up to 20%, and they always keep one) and your odds of success. You pay half the book value of those plants plus marketing strength whether or not it works, and on success the plants move to you intact. See [Corporations](/wiki/corporations) for the attack formulas.

The practical upshot: growth is slower, more deliberate and more defensible than it was under the older tiers. A rival cannot conjure a sector overnight, and neither can you. Capacity arrives on a delay, so the plant you order now is the output you get later; decide where you want to be several turns out rather than reacting to this turn's prices. Unlocks in [Corporate R&D & Tech Trees](/wiki/corporate-r-and-d) shift your cost and output curves.

## What this does to your valuation

Because capacity is a **real, owned asset**, your company is valued for the durable capacity it owns, not just this turn's earnings. Valuation leans on **tangible book** (your liquid capital + sector value + construction in progress + tech assets + bank equity and bond holdings, minus bond debt) weighted *above* raw earnings power.

That capacity floor is a **depreciated high-water mark** on the sector's going-concern value: it's seeded at the moment a tier flips (so it changes nothing at first) and ratchets up as the sector's value rises. When value falls, the floor closes about 4% of the gap each turn, so a short dip is smoothed while a stale peak fades over about a game year, and it can never exceed five times the sector's current value. The practical effect: **a company holds its value through a transient profit dip**, because the assets it owns are still worth something even in a bad quarter. Your share price reflects **owned assets + earnings power**, not a single turn's profit, so think in assets, not just this turn: a dip in profit isn't a collapse if you own real capacity, and rivals who stop investing are quietly getting weaker. More on how shares are priced in [Stock Market](/wiki/stock-market).

## When a new tier goes live

When a new tier is switched on, **nothing changes on the first turn**. The flip turn itself is a no-op. From there the new mechanics **fade in gradually over roughly 240 turns**, so valuations *drift* rather than *lurch*.

This is deliberate. You get time to adapt your prices and investment level as the new rules take hold. There's no overnight shock to your corporation or the market. If you see a tier go live, you don't need to do anything immediately; just start reading the new panels (the Pricing panel, the throughput/Commodities panel, and the Capital panel each tell you why your revenue is what it is) and adjusting over the coming turns.

Applies in current worlds, which run the full plants tier; older worlds may run an earlier one. Last checked 2027-01-02, version 1.25.5. This page has no separate design page; the market-tiers reference is in [Commodities](/wiki/commodities#market-tiers-clearing-and-capital).
`;
