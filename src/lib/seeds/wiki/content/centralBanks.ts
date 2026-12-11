export const centralBanksContent = `# Central Banks

One player in each country decides what money costs. The **Central Bank Chair** sets the **prime interest rate**, and that single number moves savings yields, loan costs, bond coupons, the exchange rate and inflation. The price of the job is **scrutiny**, a public score built from inflation and growth: miss on either and the bank is believed less, and the chair's rate moves land with less force.

Fully command economies run a passive monobank instead and the automatic rate setter does not fire. See [Planned / Command Economies](/wiki/planned-economies). The US Federal Reserve is run by a committee, covered on [FOMC / Rate-Setting Board](/wiki/fomc).

## Getting the chair outside the US

**Nominations.** The holder of the country's executive office (President, Prime Minister or equivalent) nominates, at 1 action each, up to 3 player characters who live in a country the bank covers. Nominations open in the final 48 turns of a chair's term, whenever the seat is vacant, and at any time while an autonomous caretaker holds it. The head of government cannot be nominated, and neither can a cabinet member: leave the cabinet first. On a bank shared by several countries, the executive of any member country can nominate a player character from any member country into the one pool.

**The draw.** The draw runs when a term ends, when the seat is vacated (resignation, dismissal or removal), and for a bank that has never had a chair. It picks one nominee at random. Lobbying shifts the odds: weight is 1 + lobbying / 500,000, so 500,000 of lobbying doubles a nominee's weight. Any character in the bank's country can lobby, but only for someone already nominated, and pays in the bank's currency. Sitting heads of government, their deputies, ceremonial heads of state and cabinet members are skipped by the draw. A chair's acceptance clears every nomination and all lobbying.

**Accepting.** The chosen player has **24 turns to accept**, and cannot accept while holding an executive office or a cabinet seat. If you decline, or let the clock run out, the draw repeats without you for that cycle. The 192-turn term starts when you accept.

**No nominee.** If no one is eligible, the seat is left vacant or, when NPP autonomy is on, an autonomous caretaker is seated for a 192-turn term. The caretaker serves that whole term: nominations stay open, but the draw that can replace it runs when the term ends, or earlier if the seat is flagged for automatic fill. The caretaker sets the rate by rule, weighing measured slack (the output gap and unemployment), until a player takes over.

**Leaving.** A chair can resign, and the head of government can dismiss a player chair (see below). A chair who takes executive office (head of government, deputy or ceremonial head of state) is removed on the next turn. A chair who moves country resigns the post (see [Relocation](/wiki/relocation)). Each of these opens the draw.

## Getting the US Fed chair

The sitting US President can nominate a player or an eligible non-player politician for the vacant chair seat. The nominee must be outside the committee. The Senate votes on the nomination. After confirmation, a player has 24 turns to accept the appointment. An eligible NPP takes office at confirmation. If the player declines or lets the offer expire, the seat stays vacant for another nomination. See [FOMC / Rate-Setting Board](/wiki/fomc) and [Confirmation Process](/wiki/confirmation-process).

Is it worth it? You gain +3 actions and the influence, and you risk losing 1.5 actions per turn once scrutiny passes 25, so the net is +1.5. Position bonuses stack: the +3 actions add to any other office, though your national influence is the highest tier you hold.

## The limits you work inside

Each turn the game scores the chair, and each time the chair acts the game checks the move against hard limits.

| What | Value |
| --- | --- |
| Prime rate range | 0% to 100%, in steps of 0.25 |
| Largest hike in one move | 0.75 points normally; widens to 3 points (+5 pp over target), 6 points (+12 pp), or 12 points (+22 pp) |
| Largest cut in one move | 1.75 points normally (cuts bigger than 0.75 cost 10 scrutiny); widens without extra scrutiny during deflation (-4 pp: 3 points, -6 pp: 6 points) or when unwinding restrictive crisis rates (up to 12 points in deflation) |
| Wait between rate changes | 6 turns normally; shortens to 3 turns in high inflation (+10 pp) or deflation (-4 pp), and 2 turns in severe inflation (+20 pp) or deep deflation (-6 pp) |
| Chair term | 192 turns (4 game years) |
| Time to accept a nomination | 24 turns |
| Scrutiny that costs you actions | Above 25: you lose 1.5 actions per turn |
| Chair bonus | +3 actions per turn, plus the cabinet tier of national influence (+1.5 per turn) |
| Scrutiny gain | Inflation and growth part capped at 8 per turn. Decays 5% per turn |
| Relief for holding a correct stance | 6 scrutiny after 3 turns in a row |
| Price of government interference | 12 for a rate override, 18 for dismissal, 22 for a statute |
| Scrutiny kept through a non-US draw | x0.75 when a pick is proposed and x0.75 again when it is accepted (about 56%). x0.75 if the seat is left vacant |
| Currency regime change | Once per 48 turns |
| FX band: narrowing or cancelling | 6-turn cooldown. Failed defence adds 15 scrutiny |
| Reserve requirement | 5% to 95%. Default 10% (modern worlds) or 20% (historical) |
| QE, QT and other money operations | One operation per 6 turns |

![Map of the chair's five levers (prime rate, reserve requirement, QE and QT, FX band, independence) with what each moves first and what it reaches next.](/wiki-images/diagrams/central-banks-lever-map.svg)

## Setting the prime rate

The Overview tab on the Central Bank page is where the rate lives. Check the real rate (prime minus inflation) against the neutral rate shown there, and check slack: high unemployment makes a cut less inflationary. Then move within the limits.

\`\`\`guide-screenshot
central-bank
\`\`\`

*The Federal Reserve page. The header shows the prime rate, inflation, savings flow, and reserves. The rate corridor shows the prime rate against the inflation band, and the left panel shows the Chair's term and public scrutiny.*

If a rate change is refused, one of these applies: the 6-turn wait, a size limit, the 0 to 25 range, a currency peg with open capital (see below), a government-controlled bank (only the head of government or finance minister can move the rate), a command economy, or (at the US Fed) a move the board has not voted through, since the chair cannot set the rate alone while governors sit.

Rules of thumb that hold up:

- Compare the real rate with neutral, not the nominal rate. A 2% prime with 5% inflation is loose.
- Hike early. A bank that waits for inflation to peak has already lost credibility.
- Do not cut into a supply shock. Easier credit does not make oil or food.
- Do not defend a band the market does not believe, and cancel it before reserves run dry.
- Do not fire a chair to shed scrutiny. The bank keeps all of it and takes 18 more. Waiting costs less.

## Scrutiny: the chair's report card

Scrutiny (0 to 100) is the chair's public record. Each turn:

\`\`\`
inflationGapBeyondBand = abs(inflation - targetInflation) - 0.5
inflationDelta = inflationGapBeyondBand x (1 outside the band, 0.5 inside)
growthDelta = (2.0 - gdpGrowth) x 0.5
\`\`\`

The growth target is 2.0%. The inflation target depends on the bank and era. Inflation more than half a point on either side of target raises scrutiny. Inflation within the band supplies relief. Growth below 2.0% adds scrutiny, while stronger growth lowers it. The game adds the inflation and growth contributions. If their sum is relief, it applies the multiplier max(0.1, 1 - scrutiny / 150). Independently, 5% of the existing score fades each turn.

At 20 scrutiny, 4% inflation against a 2% target adds 1.5, and 1% growth adds 0.5. After decay, scrutiny becomes 20 x 0.95 + 2 = 21. A single turn's inflation and growth can add at most 8. One-off penalties such as a rate override or an oversized cut come on top.

Scrutiny is not only a score. A discredited bank is believed less, which costs the country:

- Rate moves shift inflation expectations by 0.6 + 0.4 x (1 - scrutiny / 100) of their full effect. A spotless bank gets all of it, a ruined one 60%.
- New sovereign bond coupons carry up to 1.5 extra points at 100 scrutiny, in a straight line (1.5 x scrutiny / 100).
- An FX defence buys 70% to 100% of its normal market effect, and the reserve cost is the same either way.
- Domestic banks capture 80% to 100% of the household deposits they would otherwise win.

\`\`\`wiki-chart
central-bank-scrutiny-multipliers
\`\`\`

Policy still works at any scrutiny. A discredited bank can still cause a recession with a big enough hike. It just costs more to be believed.

### Buying your way back: resolve

Results are slow, nerve is not. If your prime rate sits within half a point of the bank's policy target (set from the neutral rate, inflation, and growth) for **3 turns in a row**, scrutiny falls by 6, whatever inflation does. The streak then restarts. Break it and it resets to zero. The chair panel shows your streak.

At 40 scrutiny with inflation on target and growth at 2%, decay and the dampened inflation relief bring scrutiny to about 33.8 after three turns. Completing the resolve streak takes off another 6, leaving about 27.8.

### When the government takes the wheel

A government can take control of its bank. The price is paid in scrutiny by the **institution**, not the person: 12 to set the rate directly (only while the bank is government-controlled), 18 to dismiss the sitting chair, 22 to revoke independence by statute. Granting independence refunds nothing, so repeated grants and revocations cannot launder the score.

Changing the person does not reset the score. In a non-US handover through the draw, scrutiny is multiplied by 0.75 when a pick is proposed and again when the pick accepts, so about 56% survives; a seat left vacant for lack of nominees also takes x0.75. Resigning leaves 75% of the score, the same as an expired term. A dismissal adds 18 before the replacement draw starts, so firing a chair always costs more than waiting the term out. Only a player chair can be dismissed.

While a bank is government-controlled the chair is still chosen the usual way, but only the head of government or the finance minister can move the rate. The Bank of England had no operational independence until 1997, so a British world that starts earlier opens with the Treasury setting Bank Rate, and Parliament must legislate the change. Time passing does not do it. Granting independence gives the Bank of England back to its single governor; only the US bank gets a rate committee. A bank shared across countries, like the European Central Bank, cannot have its independence legislated by one member, and a euro member's own independence law leaves rate-setting with the euro authority.

### How a computer-run chair sets the rate

A caretaker chair, and any other computer-run chair, aims for the neutral rate plus the inflation gap: for every point inflation runs above target, the target rate rises one point, and it falls one point for every point below. Slack and growth adjust it too. The chair closes half of the gap to its target on each eligible move, and never aims below 0.25. A chair's alignment can change the weights and the inflation target. With inflation on target, the target rate is the neutral rate.

The offline long-run budget projections (the published 2027 to 2050 tables) use the same rule, so a hotter-inflation scenario there raises borrowing costs and the interest share of revenue. The live game is not changed by this.

## Money operations and bank reserves

**Money operations (Money supply tab).** QE has the bank buy units of one of the country's sovereign bonds from the public at market price, and the cash it pays is new money. QT sells bank-held units back and destroys the cash. You choose the bond and the number of units, limited by the units available. At most one operation per 6 turns. Holdings lift that bond's price by half the bank's share of the issue, up to 20%. These move money and bond prices first and real activity later, so use them when the bond market is broken or the rate is stuck, not as a growth button. Liquidity injections are capped at 3% of GDP and direct treasury advances at 1% of GDP.

![Central Bank Money supply tab with M1 and M2, the monetary stock and bond holdings](/wiki-images/screens/central-banks-money-supply.webp)

**Reserve requirement (Reserves tab).** Where [Private Banking](/wiki/private-banking) is open, the chair sets what share of deposits banks must hold back, from 5% to 95%. A bank's lendable room is deposits x (1 - requirement) minus loans. Raise it and banks at the old limit are frozen out of new lending. Lower it and room opens at once.

**Deposit insurance fund (Insurance tab).** Banks pay premiums into the fund. The base premium starts at 0.4% per game year and can rise to 2% as measured claims and recoveries accumulate. A reserve-based multiplier adjusts each bank's premium. The displayed **Insured cap** limits how much of each player's balance enters that premium calculation. The game scales it by era and currency from a modern reference of 5,000,000.

When a bank fails, secured central bank claims take priority. The estate applies remaining cash to cash-backed deposits, the insurance fund covers the shortfall, and the Treasury covers the rest. The Treasury can issue backstop bonds if it needs cash. The settlement returns a cash-backed player's full savings balance to the central bank once the transfer completes, including balances above the cap displayed in the Insurance tab. See [Private Banking](/wiki/private-banking) and [National Budget](/wiki/national-budget).

## The currency regime and defending it

**Choose the regime (currency regime panel on the Central Bank page).** Float, band, or peg. A country cannot have a fixed rate, free capital and its own policy rate at once. Peg or band with open capital and the policy rate is no longer yours: rate changes are refused until you float or impose capital controls. Floating with capital controls is legal but wasteful. Floating cancels any standing band. A regime can change once per 48 turns.

**Defend the currency (FX intervention tab).** Post a floor, a ceiling, and an optional maximum spend per turn. Blank means 10% of usable reserves; zero pauses spending. When the market rate leaves the band, the bank sells or buys to push it back, with at most 1% of rate pressure per turn (a peg has a 0.05% tolerance). Selling draws the currency's spread-fee reserves first, then Forex Revenue, then the general Reserve Balance. Buying the home currency needs foreign reserves; treasury cash alone cannot defend a weak currency. If the rate is still outside the band after all reserves are spent, scrutiny rises by 15 once per breach. Widening a band is free, but narrowing or cancelling waits 6 turns. The Finance Minister can move up to 0.5% of annual federal revenue per turn into reserves. Market pressure on the currency decides whether a band holds; pegged or banded currencies are also covered on [Currency Exchange](/wiki/currency-exchange).

![Central Bank FX intervention tab with the currency regime and the spread fee strength control](/wiki-images/screens/central-banks-fx-intervention.webp)

## Where a rate move lands

The prime rate feeds several systems at once:

- **Bonds.** New corporate bonds pay prime plus a credit spread. Sovereign bonds pay prime plus a term premium plus any credibility spread from scrutiny, so the prime rate sets the coupon on each new issue in the [National Budget](/wiki/national-budget). See [Corporate Bonds](/wiki/corporate-bonds) and [Sovereign Bonds](/wiki/sovereign-bonds). Policy rates also move the price of the sovereign bonds held in an [Index Fund](/wiki/index-funds) reserve. Inflation and currency falls reduce bond demand and can block the Monetize path above 8% inflation, see [Sovereign Default](/wiki/sovereign-default).
- **Savings and credit.** The base yield on central-bank savings is half the real rate and lines of credit are priced off prime. Central bank savings interest creates new money, line draws create money and repayments retire it, and interest feeds bank reserves. See [Savings & Interest](/wiki/savings-interest) and [Line of Credit](/wiki/line-of-credit). The margin line banks use for trading books costs prime plus 1.5 points, with draws creating money and repayments retiring it. See [Interbank Lending](/wiki/interbank-lending).
- **Exchange rate.** Higher rates strengthen the currency, inflation weakens it, growth strengthens it. A rate shock closes about 5% of the gap per turn, roughly 91% after 48 turns, on top of noise and trade pressure, with a final clamp of 50% below to 50% above the base rate (80% either way once a Bretton Woods world has floated).
- **Inflation and margins.** High rates cool borrowing and spending. Inflation changes every sector's profit margin, so inflation and the prime rate move margins and growth costs across [Corporations](/wiki/corporations):

\`\`\`wiki-chart
inflation-corporate-margin-effect
\`\`\`

\`\`\`wiki-chart
rate-shock-pass-through
\`\`\`

| Inflation | Margin effect |
| --- | --- |
| Below 0% | 2 points lost for each point below zero |
| 0% | +2% |
| 1% | +1% |
| 2% | 0% |
| 5% | -3% |
| 7% | -5% |
| 10% or more | -8% (cap) |

- **Corporate growth and share prices.** Revenue growth costs scale with the prime rate, so higher rates slow organic expansion. The prime rate is the base of every company's cost of capital, which sets earnings power and growth premium on the [Stock Market](/wiki/stock-market). Rate rises lower company values, and the [Market Safeguards](/wiki/market-safeguards) excuse that fall.

The chair does not control fiscal policy, which needs legislation. But the two interact: deficits lift growth and can fuel inflation, which forces hikes, which raise borrowing costs. Inflation, growth and unemployment from [National Metrics](/wiki/national-metrics) feed scrutiny and the rate target, and rates cool or heat inflation in return.

## Country differences

| Bank | Who sets the rate | What is different |
| --- | --- | --- |
| US Federal Reserve | Chair proposes, FOMC votes | Board terms, nominations by the President, Senate confirmation. The chair alone cannot move the rate. The move size, wait and scrutiny rules cap what the [committee](/wiki/fomc) can do. |
| Bank of England | Treasury in worlds that start before 1997, until Parliament grants independence; the Bank in worlds that start in 1997 or later | Independence is a statute, not a date. |
| Euro area | Shared central bank | One policy rate for every member. |
| Command economies | The plan | No automatic rate setter. |
| Other national banks | The seated Chair, or the government where the bank is not independent | Same move limits and scrutiny. |

Live in every world that has an active central bank. The euro area shares one bank in worlds that have the euro (from 1999). The Central Bank page shows Savings for supported tradable currencies. Check for the Line of credit tab to see if borrowing is enabled and the FX intervention tab to see if intervention is available for that currency. The reserve requirement and insurance fund apply in worlds where private banking is open.

Last checked 2026-11-10, version 1.20.0. Exact rules: [Monetary system (design)](https://docs.lakesidegames.net/design/monetary-system-as-shipped.html)
`;
