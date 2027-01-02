export const nationalBudgetContent = `# National Budget

Borrow too much and the whole country gets poorer: a worse credit rating, less public trust in the government, and thinner profit margins for every corporation inside the borders. The national budget is the ledger that decides this. It records what the government collects in tax, what it spends and what it owes, and it moves every turn as corporations earn profits, players earn income and laws are passed.

![Budget loop: tax bases and spending set the balance, deficits drive bond issuance, debt to GDP and credit rating, which feed back into interest, public trust, margins, GDP and tax bases.](/wiki-images/diagrams/national-budget-fiscal-loop.svg)

## Where the money comes from

| Source | How it is set |
| --- | --- |
| Income tax | Three rates set by law: Low Income, Medium Income and High Income |
| Domestic corporate tax | Rate on profits of corporations headquartered in this country |
| Foreign corporate tax | Rate on profits of corporations headquartered elsewhere |
| Payroll tax | Rate set by law |
| Tariffs | Rate set by law, charged on imports |
| Sales tax | Rate set by law |
| Automation levy | Share of input spending paid by sectors running automation methods, set by the automation tax and pension levy laws (see [Automation Levy](/wiki/automation-levy)) |
| Healthcare income | Earnings of national healthcare corporations (the NHS, for example) |
| Other | Non-tax receipts that grow with GDP, plus earnings of other state-owned corporations |

Each source is a **tax base** (the amount of activity being taxed) multiplied by a rate. The rates come from enacted laws in [Bills & Legislation](/wiki/bills-legislation). The bases come from the economy: corporate profits from [Corporations](/wiki/corporations), sales from GDP, import value from [Tariffs](/wiki/tariffs). A US-headquartered corporation running a sector in Germany pays Germany's **foreign** corporate rate on those profits. A German-headquartered corporation in Germany pays the **domestic** rate.

Tax bases grow a little every turn with wages, trade and GDP ([National Metrics](/wiki/national-metrics) supplies the growth): one 48th of the yearly growth rate per turn. A growing economy collects more tax without anyone touching a rate.

Income tax revenue weights the three groups by how many people are in each and how much they earn. A high earner counts as four times a low earner (relative earnings of 2 against 0.5). A change to the High Income rate therefore moves revenue more than its share of the population suggests.

Two other flows land here. Fund dividends are taxable income for holders, so [Index Funds](/wiki/index-funds) feed the income tax base. Profit from [National Corporations](/wiki/national-corporations) remits into the budget while losses and draws flow out, and the treasury pays compensation and receives remittance from companies absorbed by [Nationalization](/wiki/nationalization).

## Where it goes

- **Enacted laws.** Each law that passes with a budget cost adds a permanent yearly cost, grouped by category (healthcare, defence, education and so on). The budget panel lists every active law and how its cost is worked out (per person, share of GDP, or a fixed amount).
- **State grants.** Transfers from the national budget to state budgets.
- **Debt interest.** What the country pays on its sovereign bonds. This is already inside total spending, so it is not subtracted a second time.

Government healthcare spending buys healthcare services and defence spending buys ordnance, which drives demand for [Commodities](/wiki/commodities); in planned economies education spending also buys state media advertising. Building upkeep above or below the envelope tilts the budget balance metric, and the department appropriation sets the size of that envelope (see [Cabinet Projects & Buildings](/wiki/cabinet-projects)). Funding options and weather disasters draw down the treasury, and a turn the treasury cannot cover makes no progress on a funded programme (see [Crisis Interaction](/wiki/crisis-interaction)).

## Running a deficit

Surplus is revenue minus spending. A positive surplus strengthens the treasury. A negative one is a deficit. Each turn the treasury balance moves by one 48th of the yearly balance before debt interest, and then debt service is taken off. Deficits also add inflation pressure in [National Metrics](/wiki/national-metrics).

Every 12 turns, the country can issue [Sovereign Bonds](/wiki/sovereign-bonds) to cover a quarter of its annual deficit plus eligible principal coming due. Rollover can happen even when the budget is in surplus because it refinances existing debt. The amount is capped by the remaining recorded debt and excludes bonds the market pool exchanges directly for new bonds.

**Debt-to-GDP = total debt principal divided by GDP** (GDP smoothed over recent turns, so one noisy turn cannot change the rating).

### The credit rating

The debt-to-GDP ratio sets a rating from AAA to CCC. The rating sets the budget's borrowing rate and a yearly hit to public trust.

\`\`\`wiki-chart
credit-rating-borrowing-ladder
\`\`\`

| Debt-to-GDP | Rating | Borrowing rate | Public trust hit at fiscal close |
| --- | --- | --- | --- |
| up to 60% | AAA | 2.0% | 0 |
| up to 80% | AA | 2.5% | 0 |
| up to 100% | A | 3.5% | 0 |
| up to 120% | BBB | 5.0% | 0 |
| up to 150% | BB | 7.0% | -5 |
| up to 250% | B | 10.0% | -10 |
| above 250% | CCC | 14.0% | -15 |

The rating always reads the current ratio. A country's starting position in a scenario does not soften it. Crossing into a worse band raises the rate gradually, over the next 10 points of GDP: at 125% of GDP it is halfway from 5% to 7%. The borrowing rate applies to debt not yet covered by bonds. Bonds already issued keep the coupon they were sold with, and new bonds get a coupon from the central bank's prime rate (see [Central Banks](/wiki/central-banks)). Low investor confidence adds to the rate, and an active IMF program caps it.

The trust hit lands on [Government Approval](/wiki/government-approval): weaker credit ratings cut public trust, and a deficit of 5% of GDP or more can trigger the Fiscal Crisis modifier. The national budget also affects approval directly. Debt of at least 115% of GDP costs 1 point. A deficit of at least 2% costs 1 point, rising to 3 points at 5%. A surplus of at least 0.5% earns 1 point, with a second point when the surplus reaches 1% and debt is at or below 90% of GDP. At the far end, the debt-to-GDP ratio is what can push a country toward [Sovereign Default](/wiki/sovereign-default), which writes debt down, cuts the credit rating and closes the bond market for a while.

### What the books do to corporations

Every corporation in a country feels the national finances through its profit margin, measured in percentage points.

\`\`\`wiki-chart
debt-to-gdp-corporate-margin-effect
\`\`\`

\`\`\`wiki-chart
deficit-corporate-margin-effect
\`\`\`

| Debt-to-GDP | Margin effect |
| --- | --- |
| Up to 50% | None |
| 50% to 100% | -0.5 points for every 10 points above 50% (-2.5 at 100%) |
| Above 100% | -2.5 plus -1 for every 10 points above 100%, never worse than -5 |

Deficits push the other way. A deficit adds +0.5 margin points per 1% of GDP, up to +5 at a 10% deficit. A surplus adds nothing. A deficit therefore stimulates the economy in the short run, while high debt drags on it. Subsidy laws add a further +7.5 margin points to the sectors they cover and show up as spending.

### A country at 110% debt

Say a country has GDP of 2,000 and debt of 2,200 (money units in its own currency).

- Debt-to-GDP is 110%, so the rating is BBB, the borrowing rate is 5.0% and there is no trust hit.
- The margin drag is -2.5 for the first 100%, plus -1 for the next 10 points: **-3.5 points**.
- Revenue is 800 and spending is 860, so the deficit is 60, or 3% of GDP. That adds **+1.5 points**.
- Net effect on every margin in the country: -2.0 points.
- The quarterly deficit is 60 / 4 = 15. The treasury adds principal that needs refinancing and deducts available cash before issuing new bonds. If cash covers the full quarter, it pays maturing bonds without renewing them.

If debt keeps climbing to 3,000 (150%) the rating is still BB, but now each fiscal close costs 5 trust points and the margin drag has hit its -5 floor.

## Year end and the debt ceiling

A game year is 48 turns. Fiscal year processing runs once a year, at turn 40 (October). It freezes revenue, spending, rates, debt and the list of active laws into a record used for year-on-year comparisons, applies the public trust hit for the current rating, and updates grants. Tax bases already grow every turn, so closing the year does not add a second jump.

Each country has a statutory debt ceiling. At fiscal close, if debt has reached 95% of the ceiling or passed it, the legislature raises the ceiling to 110% of current debt. A US raise also clears the debt ceiling crisis flag. The ceiling does **not** stop borrowing. A national bill that breaches it only triggers a warning. The real costs of high debt are the rating, trust hit and margin drag above, and they apply whether or not the ceiling is breached. East Germany's borrowing limit cannot fall below 40% of smoothed GDP.

If a country is under an IMF sovereign bailout (see [IMF Sovereign Facility](/wiki/imf-sovereign-facility)), fiscal close scales every spending line, including grants and debt interest, down by the same factor until spending equals revenue. No deficit is allowed while the program runs. The facility's payment cap is set by revenue, and its loan size is the bonds maturing in the next 12 turns plus the yearly deficit.

## State budgets

Each state has its own budget. Its income comes from state income and sales tax, state corporate tax, property tax and grants from the national budget, and its balance is the running total of its surpluses and deficits.

In the US, formula grants (Medicaid, the Highway Trust Fund, education block grants and SNAP) are worked out and paid at fiscal close. In the UK, Japan, Germany, Russia and China, regional budgets are recalculated every other turn from the regional economy and enacted laws. The UK Budget bundles tax rates and programme levels into one confidence vote in the Commons and writes to the same ledger as ordinary laws.

## Pulling the levers

Open a country's Budget page to see revenue by source, spending by category, the credit rating and the list of enacted laws with their costs. Legislators and heads of government change the budget through [bills](/wiki/bills-legislation): tax rate bills, spending bills, subsidies and tariffs. Each enacted law stays in the ledger, so you can trace any surplus or deficit to the law behind it.

![Federal Budget page showing revenue, spending, surplus, debt to GDP and credit rating](/wiki-images/screens/national-budget-country-budget.webp)

- Raise a surplus: raise income, corporate or tariff rates, or cut discretionary spending categories.
- Stimulate with a deficit: cut tax rates or add spending, and let quarterly bonds cover the gap.
- Bring the rating up: lower debt against GDP. A smaller deficit slows new borrowing, and GDP growth shrinks the ratio. Watch the 60%, 100% and 150% lines, where the costs jump.

## Your own income tax

Characters pay income tax on what they personally earn: corporate salary, dividends (including index fund dividends), bond coupons, savings interest and bank deposit interest. Starting capital, transfers between characters, borrowing, campaign fundraising and repaid principal are not taxed.

- **Your tier.** The game scales up to 12 turns of taxable earnings to a yearly figure and compares it with median income in your home region. During your first 12 taxable turns, it uses the turns observed so far. Below 75% of the median you pay the Low Income rate. From 75% up to just under 200% you pay Medium Income. At 200% and above you pay High Income. With a state median of 40,000, Low is under 30,000, Medium is 30,000 to 79,999 and High is 80,000 or more. Your earnings are first adjusted for the country's accumulated price level, so earning the same real income while prices rise does not push you into a higher tier. The same adjustment applies when tax is assessed. A share sale uses your recorded tier and the tax rates in effect at the sale. In a world where prices are not tracked, no adjustment is made. If you earned 6,000 in 12 turns, that scales to 24,000 a year, so you are in the Low tier.
- **Who gets the tax.** The national rate for your tier goes to the national treasury and your home state's rate for the same tier goes to the state budget. Together they can never be more than the income itself.
- **When it is charged.** The game can withhold when it credits taxable income. The turn also assesses eligible receipts without withholding and can collect unpaid tax.
- **If you cannot pay in full.** Available cash pays part of the bill. Only the remaining debt counts against your wealth, and later turns collect more.
- **Share sales.** Tax on realized profit is held back before the proceeds reach your wallet, and your cost basis comes back tax free. Short Term Holdings profit uses income tax rates. Holdings become long-term at 48 turns, and their profits use capital gains rates. See [Stock Market](/wiki/stock-market). If you buy 100 shares at 10 and sell at 15 with a 20% rate, the profit is 500, the tax is 100 and you receive 1,400 in cash. The sale screen shows gross proceeds, tax withheld and net cash, and warns about earlier unpaid tax that a later turn may collect.

Check your tier before a big sale. Your portfolio tax statement shows tax assessed, amounts paid or withheld, remaining debt and the last collection turn.

Two questions come up often. *Why did my sale pay less than expected?* Tax on the profit was withheld before the cash arrived. *Why is my wealth lower after I earned income?* Any tax you could not pay yet counts as debt against your wealth.

Every world has national budgets for every country. The rules differ by country: US formula grants, regional budgets in the UK, Japan and Germany, the UK Budget vote, and East Germany's minimum borrowing limit. Fixed per-person policy costs scale with the country's GDP per person, so poorer and early-era economies are not hit by modern prices. IMF austerity applies only while a country is under a bailout.

Last checked 2026-11-10, version 1.20.0. Exact rules: [National Budget (design)](https://docs.lakesidegames.net/design/national-budget.html). See also: [Glossary](/wiki/glossary)
`;
