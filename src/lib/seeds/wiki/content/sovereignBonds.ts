export const sovereignBondsContent = `# Sovereign Bonds

If you want income that does not depend on any company staying solvent, you lend to a country. A country that spends more than it taxes issues **sovereign bonds** to cover the gap, and players, corporations and imperial characters buy them for steady coupon income. They trade like [corporate bonds](/wiki/corporate-bonds) but are backed by a whole nation, and they do not default through the bond system. Instead, a separate [sovereign default](/wiki/sovereign-default) crisis handles a country that can no longer sell its debt.

## Buying one

From any country's stock exchange page, you can browse available sovereign bonds and buy units from the bond market pool at its asking price, which is 1% above the bond's market price before any pool adjustment. There is no minimum beyond 1 unit (1,000 face value in the bond's currency). No single holder may own more than 25% of one sovereign issue.

- **Players:** Purchase from personal cash, receive coupon payments each turn (in the bond's currency). A [line of credit](/wiki/line-of-credit) counts that coupon income toward what you can borrow against, and a frozen line redirects it to the loan.
- **Corporations:** Purchase as an investment, coupons flow into liquid capital.
- **Imperial characters:** Can also hold bonds and receive coupon income.

You lend to the government and receive the coupon every turn, then your face value at maturity. Hold to maturity for scheduled payments, or sell early at the current market price. When rates fall, existing fixed-rate bonds generally rise in price.

Each sovereign bond is denominated in the issuing country's currency. A US Treasury bond pays coupons in USD; a UK gilt pays in GBP; a Japanese government bond pays in JPY. Bond coupon payments and maturity returns are paid in that currency. When the issuer's Treasury funds debt payments from cash, character holders receive coupons and maturity payments in the bond's currency. In worlds on the older budget model, the game converts foreign payments to a regular character's home currency at the market-maker rate. Changes in [Currency Exchange](/wiki/currency-exchange) affect what a foreign bond is worth to you. Corporate holders receive coupons in their own liquid capital currency. If you expect JPY to strengthen against your home currency, buying Japanese government bonds gives you both coupon income and FX appreciation.

| Country | Example bond currency |
| --- | --- |
| United States | USD |
| United Kingdom | GBP |
| Japan | JPY |
| Germany | EUR |
| Ireland | IEP |
| Brazil | BRL |
| China | CNY |
| Nigeria | NGN |

The maturity ladder depends on the world's starting preset. The classic ladder uses 48, 96 and 240 turns (1, 2 and 5 game years), with a default split of 25%, 35% and 40%. The 2027 preset also issues 480- and 1,440-turn bonds (10 and 30 game years). Its debt manager borrows for longer when the policy rate is low relative to its history and for shorter periods when it is high. A confirmed Finance Minister can replace the default split from their cabinet office, once every 24 turns.

## Where new bonds come from

The treasury checks its borrowing need **every 12 turns**. It starts with two figures from the [National Budget](/wiki/national-budget) and the bond register.

**Deficit component:**
\`\`\`
quarterlyAmount = annualDeficit / 4
deficitAmount = floor(quarterlyAmount / 1,000) * 1,000
\`\`\`
If the budget is in surplus, this component is zero. The amount is rounded down to a whole bond unit (1,000 face value).

**Rollover component** covers principal due in the next 12 turns, capped by recorded debt and excluding units the market pool can exchange for new bonds at par.

**Spendable cash** reduces the combined borrowing need in worlds with funded treasuries. Cash already owed on bank claims stays reserved. For example, a treasury needing 10 million for the deficit and 2 million for maturities with 9 million free needs to borrow 3 million. The cash stays in the treasury until payments fall due.

At maturity the treasury checks whether it can pay all principal due over the next 12 turns and still cover the quarterly deficit and open bank claims. If so, it pays the market pool in cash and retires the debt. Otherwise the pool can renew its share. Contracts and payments already in progress keep their terms.

Bonds maturing within 12 turns also count toward the loan size under the [IMF Sovereign Facility](/wiki/imf-sovereign-facility).

| Rule | Value |
| --- | --- |
| Issuance interval | Every 12 turns |
| Deficit before cash offsets | A quarter of the annual deficit, rounded down to whole 1,000 units |
| Maturity ladder | 48, 96 and 240 turns in classic worlds; 2027 also adds 480 and 1,440 turns |
| Term premium | +0.25 points at 96 turns, +0.75 at 240, +1.25 at 480, +1.75 at 1,440 |
| Unit face value | 1,000 in the bond's currency |
| Issue price | 1.0 (par) |
| Minimum purchase | 1 unit |
| Most one holder can own | 25% of an issue |
| Failed auctions before a default crisis | 3 in a row, each with demand below 0.7 of supply |
| Public trust penalty at BB / B / CCC | -5 / -10 / -15 |

| Field | Value |
| --- | --- |
| Face value | 1,000 per unit (in the bond's currency) |
| Maturity | Set at issuance from the world's maturity ladder |
| Market price at issuance | 1.0 (par) |
| Units start in | Public float, for the units the market pool underwrites (available to buy immediately); the rest place in later turns as pool cash allows |
| Can default in bond processor | No; sovereign distress is handled by the crisis system |

When bonds are placed, the national budget is updated at once:

- **Principal increases** by the face value actually placed
- **Annual interest cost** increases by \`couponRate% * totalIssued\`
- **Surplus decreases** (or deficit increases) by the new interest cost
- **Debt-to-GDP ratio** updates, which affects the country's credit rating

When bonds mature, the process reverses: principal and interest obligations are reduced, improving the surplus figure.

Each turn, the bond system issues any scheduled bonds, places unsold units as the pool's cash allows, pays coupon interest to all holders (the cost sits in the national budget's debt interest line), updates market prices based on current interest rates and time to maturity, settles matured bonds (returns face value to holders, reduces national debt) and records history snapshots. Sovereign bond coupons are ledgered as government coupon payments. This is not the same as the Monetize sovereign-crisis resolution, which is a separate executive action and is blocked while inflation is above 8%.

![The treasury checks funding needs every twelve turns and settles interest and maturities each turn.](/wiki-images/diagrams/sovereign-bonds-issuance-flow.svg)

## What the coupon is

Sovereign bonds use the **central bank prime rate** as their base, plus a term premium for longer maturities, a spread for the country's credit rating, and a spread when the country's democratic health is poor:

\`\`\`
couponRate = primeRate + termPremium + ratingSpread + democraticSpread
\`\`\`

The rating spread is 0 at AAA, 0.5 at AA, 1.5 at A, 3 at BBB, 5 at BB, 8 at B and 12 at CCC points. Unlike corporate bonds, there is no separate corporate risk premium. Corporate bonds pay the same rating spread plus a 1.0 point premium over prime. Paper reissued when the market will not refinance maturing float also carries a credibility spread if the Central Bank Chair has let scrutiny climb. When the [Central Bank Chair](/wiki/central-banks) raises rates, newly issued bonds carry higher coupons, and existing bond prices move.

An AAA country with a prime rate of 3.0% and an annual deficit of 240,000,000 has a deficit component of 60,000,000 this quarter, which is 60,000 units, plus any rollover. With the classic default split, 25% becomes 48-turn paper at 3.0%, 35% becomes 96-turn paper at 3.25% and 40% becomes 240-turn paper at 3.75%.

You buy 100 units of the 48-turn paper at par. The pool's ask is 1% above par, so you pay about 101,000. You earn 100,000 x 3.0% = 3,000 a year, or **62.50 per turn**, and get 100,000 back after 48 turns.

Now the central bank raises the prime rate to 5.0% straight after you buy. Your bond still pays 3.0%, so the market price falls to 0.981. The pool bids 1% below that, so selling immediately returns about 97,100. If you hold to maturity the price pulls back to par and the drop does not matter. Selling before maturity is where rate risk bites.

## Why the price moves

Sovereign bond prices update each turn based on the present value of remaining cash flows: the present value of the remaining coupons plus the present value of the par repayment, discounted at the current prime rate.

\`\`\`wiki-chart
sovereign-bond-price-by-prime-rate
\`\`\`

- **Rising prime rates → falling prices** (existing bonds become less attractive)
- **Falling prime rates → rising prices** (existing bonds offer above-market coupons)
- **Near maturity:** Price converges toward par regardless of rates
- **Recovery value:** If a corporate bond defaults, price drops to 0.1 (10 cents on the dollar). Sovereign bonds do not default in the bond processor.

So buy when prime rates are high (prices are depressed) and sell when rates fall. The Central Bank Chair's rate decisions directly move sovereign bond prices.

## How debt sets the rating

The country's debt-to-GDP ratio, from [National Metrics](/wiki/national-metrics), determines its credit rating, which sets the rating spread on new bonds. The Interest Rate column below is the rate the budget charges on debt not yet carried by bonds. Crossing into a worse band raises it gradually, over the next 10 points of GDP. Low investor confidence after takings under [Nationalization & National Corporations](/wiki/nationalization) raises the government's borrowing rate too.

| Debt-to-GDP | Rating | Interest Rate | GDP Growth Penalty | Public Trust Penalty |
| --- | --- | --- | --- | --- |
| <= 60% | AAA | 2.0% | 0 | 0 |
| <= 80% | AA | 2.5% | 0 | 0 |
| <= 100% | A | 3.5% | -0.1% | 0 |
| <= 120% | BBB | 5.0% | -0.2% | 0 |
| <= 150% | BB | 7.0% | -0.3% | -5 |
| <= 250% | B | 10.0% | -0.5% | -10 |
| > 250% | CCC | 14.0% | -0.7% | -15 |

\`\`\`wiki-chart
sovereign-bond-rating-tiers
\`\`\`

Public-trust penalties apply at fiscal year close. The table's GDP value is not applied as its own number; debt instead drags growth through the per-turn corporate margin penalty below. Risk scoring uses the country's current smoothed debt-to-GDP ratio; the historical sovereign-risk anchor is retained for seed and migration provenance, but does not rescale live risk.

## What national debt does to corporations

High sovereign debt has real economic effects on every [corporation](/wiki/corporations) operating in the country, through two channels.

| Debt-to-GDP | Corporate margin effect |
| --- | --- |
| Below 50% | No penalty |
| 50-100% | -0.5% per 10 percentage points |
| Above 100% | -2.5% base + -1% per additional 10 pp, capped at -5% |

This means a heavily indebted country actively hurts every corporation operating there, though the penalty is capped well short of crippling margins outright. Passing legislation to reduce the deficit (raising taxes or cutting spending) improves conditions for corporations across the board, and if you hold significant sovereign debt, it benefits your bond portfolio too.

Conversely, deficit spending provides a short-term stimulus: **+0.5% to all corporate margins per 1% of GDP deficit**, capped at +5%. This is a separate effect from the debt penalty: a country can have both high debt (hurting margins) and an active deficit (helping margins) simultaneously.

## When nobody wants the bonds

While sovereign bonds do not "default" in the ordinary bond processor, a country can enter a **sovereign default crisis** when **three consecutive fiscal-year sovereign bond auctions fail** (market demand ratio below 0.7). Auctions are evaluated once a year at fiscal year close, so this takes three years in a row. When this happens:

- The country enters crisis status
- The Executive proposes one of four resolutions: **IMF Bailout**, **Repudiate**, **Restructure**, or **Monetize**
- The Legislature ratifies (or rejects) the choice
- Existing bonds may be restructured (haircut + maturity extension) or repudiated (written down)

A default or restructure writes bonds down and closes the market for 16 to 48 turns. See the country dashboard and the World Crises page for crisis tracking, and [Sovereign Default](/wiki/sovereign-default) for the resolutions. A separate **Debt Sustainability Index** (0 to 100) provides a forward-looking warning gauge but is not the crisis trigger itself. Short of a crisis, sovereign bonds remain the safest income-generating investment in the game: no default risk in the bond processor, predictable coupon payments, and automatic maturity settlement.

Applies in every world where the country has a national budget, which covers the eight modelled issuers (United States, United Kingdom, Japan, Germany, Ireland, Brazil, China, Nigeria) and any other country with a budget; countries without one do not issue. Rates and credit tiers follow each country's own central bank and debt. Last checked 2026-10-29, version 1.18.0. Exact rules: [Sovereign Bonds design page](https://docs.lakesidegames.net/design/sovereign-bonds.html)
`;
