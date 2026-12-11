export const sovereignDefaultContent = `# Sovereign Default

Three failed bond auctions in a row and a country is in a debt crisis. Its leader has 12 turns to pick one of four ways out, the legislature must approve it, and everyone who holds that country's bonds or does business there feels the result: bondholders take losses, companies lose profit margin, and the leader loses standing. If you hold sovereign bonds, run a company in a heavily indebted country, or sit in a legislature, this page tells you what to watch for and what each way out costs you.

## How a country slides toward default

Once a year, when the country's budget year closes, its government bonds are tested against investor demand. The yearly auctions and the bonds being held, from [Sovereign Bonds](/wiki/sovereign-bonds), set the demand. The game scores demand as a **demand ratio**: 1.0 means investors bought everything on offer, 0.5 means they bought half of what was needed. If the last primary bond auction was only partly filled, the demand ratio cannot be higher than that fill rate.

\`\`\`wiki-chart
sovereign-default-demand-curve
\`\`\`

| Demand ratio | Result | What it means |
| --- | --- | --- |
| 1.0 or more | Subscribed | Healthy. The failure count resets to 0. |
| 0.7 up to 1.0 | Undersubscribed | Warning. The failure count resets to 0, but the country is flagged. |
| Under 0.7 | Failed | The failure count goes up by 1. |

Demand starts at a base of 1.2 and is pushed down by high debt, high inflation, a falling currency, a recent default and low trust. Debt as a share of GDP pushes demand down, and a bigger deficit raises how much has to be sold, which thins the support from bonds already held ([National Budget](/wiki/national-budget)). Inflation and the currency's fall feed straight into it ([Central Banks](/wiki/central-banks)). A coupon (the interest rate the country pays) above the 4% global benchmark pushes it back up, and so do bonds already held by companies and players (the IMF's holdings do not count), up to a cap. The exact formula is on the technical page.

Take Country A, with debt at 120% of GDP, inflation of 8%, a stable currency, trust of 0.4 and a 5% coupon. Base 1.2, minus 0.18 for debt above 60% of GDP, minus 0.06 for inflation above 5%, minus 0.04 for low trust, plus 0.05 for the coupon premium gives a demand ratio of 0.97. That is undersubscribed: a warning, not a failure.

Country B has debt at 240% of GDP, inflation of 12%, a currency that fell 20% over 10 turns, trust of 0.3 and the same coupon. The sum is 0.03. That is a failed auction, and two more in a row start the crisis.

To stay out of trouble, keep debt under 60% of GDP, inflation under 5%, and offer a coupon above the benchmark to keep demand healthy. Bondholders can watch the Sovereign Debt Watch panel on the world crises page. It scores countries and shows their failed-auction streak. Once a country is in crisis the damage is set by the resolution, so the time to cut exposure is while the streak is still short.

## The crisis clock

After the third failure in a row the country goes into crisis. The clocks then run in turns:

1. The national executive (the president or prime minister, and in the United States also the vice president) has **12 turns** to pick a resolution from the Sovereign debt crisis panel on the country page. A computer-run or vacant executive picks at once. If a player executive does nothing, the game picks Repudiate for them.
2. The lower chamber of the legislature then has **24 turns** to vote on it, and where there is an upper chamber it gets another **24 turns**. Each chamber passes it with a simple majority. A tie, or no votes, counts as a rejection (see [Bills and Legislation](/wiki/bills-legislation)). Legislators should remember that a rejection means Repudiate, the harshest result.
3. If either chamber rejects it, the country is Repudiated automatically. If the proposal passes, it takes effect.

Why a forced outcome? A crisis cannot be left open: bondholders, banks and companies all need to know where the losses land.

![Timeline from the yearly auction through three failed auctions, the executive window and chamber votes to the resolution, then the lockout, scar and recovery periods.](/wiki-images/diagrams/sovereign-default-crisis-timeline.svg)

## Choosing the way out

| Resolution | Bonds | Leader pays | Market lockout |
| --- | --- | --- | --- |
| **Repudiate** | All sovereign bonds marked in default. They trade at 5% of face value. | Favorability -20, infamy +15, a no-confidence vote in parliamentary countries | 48 turns |
| **Restructure** | 40% haircut and 60 extra turns on maturity. Bonds trade at 60% of face value. | Favorability -8, infamy +5 | 16 turns |
| **IMF bailout** | Bonds untouched. Debt is covered by an [IMF loan](/wiki/imf-sovereign-facility). | Favorability -10, infamy +5 | None |
| **Monetize** | Bonds untouched. The central bank prints the money. | Favorability -15, infamy +10, a no-confidence vote in parliamentary countries | None |

Restructure and the IMF bailout are the gentlest on companies and leaders. Taking the bailout sets the recovery clock and avoids the lockout, and it is the path that creates the loan in the [IMF Sovereign Facility](/wiki/imf-sovereign-facility).

Each resolution also posts civil-unrest news events (3 for Repudiate, 2 for Monetize, 1 each for Restructure and the bailout). During a lockout, the Treasury cannot open new primary offers or sell the unplaced portion of an earlier offer. Refinancing that pays an existing maturity can still settle within the value of the debt being retired. Monetize cannot be chosen once inflation is above 8%, and if inflation climbs past 8% while the legislature is still voting, the country falls back to Repudiate. Monetize only works while inflation is 8% or lower.

Monetize prints the financing gap (bonds that must be paid out in cash within 12 turns plus the yearly deficit). Inflation rises by the printed amount divided by GDP, times 5, and the currency falls by 40% of that fraction. A gap of 9 billion on a GDP of 300 billion is 3% of GDP, so inflation jumps 15 points and the currency drops 6%.

Repudiate reduces real output by 12% over the next 3 turns. Restructure reduces it by 6% over the next 2 turns. Each installment applies to real regional output, which feeds the national GDP calculation. The IMF bailout and Monetize have no fixed output reduction.

## Who loses what

**If you hold the country's bonds.** Repudiate is the worst case. Your bonds trade at 5% of face value, so you lose about 95%. Restructure costs you 40% of face value and your money is tied up 60 turns longer. Under an IMF bailout or Monetize your bonds are not marked down. Monetize hurts you through inflation instead. Defaults, haircuts and the lockout change what bonds are worth and when new ones can be sold.

**If you own a company there.** Companies headquartered in the defaulting country take a penalty for 48 turns at full strength. It fades over the next 24 turns, even if the government has already left recovery. In funded markets this is a line on the company's income statement, calculated as a share of sales. The base penalties are -18 points for Repudiate, -9 for Restructure and -4.5 for an IMF bailout, multiplied by the sector. Financial firms take 1.5 times, manufacturing, retail, real estate, construction and chemicals 1.3 times, technology, health, media, logistics and defense 1.0 times, and energy, extraction and agriculture only 0.7 times. Foreign companies feel a smaller version, scaled by the defaulting country's share of world GDP and halved. Bondholding [Corporations](/wiki/corporations) can fail.

**If you run a bank or fund.** Losses can cascade. If a sovereign write-down wipes out a major bondholder, its own creditors are tested, and so on for up to 3 levels.

**If you are the leader.** The favorability and infamy costs above are charged to the character who proposed the resolution.

The state's books suffer too: debt is written down, the credit rating drops, and the market is closed for a while (see [National Budget](/wiki/national-budget)).

## The scar and recovery

Every resolution leaves a **scar**. It lowers the country's bond demand ratio by 1.0 right after the default, and the penalty shrinks by 0.01 each turn, reaching zero after 100 turns. It makes new auctions harder but does not directly reduce GDP.

\`\`\`wiki-chart
sovereign-default-scar-decay
\`\`\`

The country is in **recovery** for at least 48 turns. A country that repudiated stays at CCC during recovery. A country that restructured can be rated B or lower. Recovery ends after the country has also run 5 disciplined fiscal turns in a row (revenue covering all spending except debt interest).

Credit and national approval recover gradually from the resolution turn. After repudiation, the credit ceiling rises through B, BB, BBB, A and AA over 12 game years. After restructuring, it rises through BB, BBB, A and AA over 10 game years. Weaker fiscal fundamentals can still produce a lower rating. These ratings affect the coupon on fresh borrowing. National government approval starts 12 points lower after repudiation or 8 points lower after restructuring and the effect tapers to zero over the same period. The recovery panel shows the current ceiling, the next change and the approval effect.

| Key number | Value |
| --- | --- |
| Failed auctions to trigger a crisis | 3 in a row |
| Failed auction | Demand ratio under 0.7 |
| Executive decision window | 12 turns |
| Vote window | 24 turns per chamber |
| Monetize blocked | Inflation above 8% |
| Repudiate lockout, margin penalty | 48 turns, -18 points |
| Restructure lockout, margin penalty | 16 turns, -9 points |
| Scar length | 100 turns |
| Minimum recovery | 48 turns, ending on a 5-turn disciplined streak |
| Bailout margin penalty | -4.5 points |

Applies to every country where players are enabled, in every world and era. Countries still marked Coming Soon cannot default. Worlds where AI parties govern non-player countries (autonomy level v1 or higher) can default such a country, but only if its debt is at 200% of GDP or more. Last checked 2026-10-29, version 1.18.0. Exact rules: [Sovereign Bonds (design)](https://docs.lakesidegames.net/design/sovereign-bonds.html). See also: [Glossary](/wiki/glossary), [Corporate Bonds](/wiki/corporate-bonds), [Corporate IMF Restructuring](/wiki/imf)
`;
