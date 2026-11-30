export const savingsInterestContent = `# Savings & Interest

When prices rise nearly as fast as the prime rate, your savings earn almost nothing. That is the first thing to know about parking cash: the yield is tied to your central bank's prime rate and to inflation, central bank interest is added once a quarter, and you can normally withdraw on demand. It is worth knowing what it pays and when a bond or a bank deposit beats it.

## What the central bank pays

The savings yield (APY, the annual percentage yield) is **half the real rate**. The real rate is the prime rate minus local inflation, never less than 0.5 points. The prime rate and its deposit bonus come from [Central Banks](/wiki/central-banks), and local inflation from [National Metrics](/wiki/national-metrics).

\`\`\`wiki-chart
savings-apy-by-inflation
\`\`\`

\`\`\`wiki-chart
savings-balance-quarterly-credit
\`\`\`

\`\`\`
realRate = max(0.5, primeRate - inflation)
APY      = realRate / 2 + centralBankDepositBonus
\`\`\`

Using the real rate closes a carry trade, where money chases the highest nominal rate. A currency with a high prime rate usually has high inflation too, so its real rate lands near everyone else's and parking money there earns no free real return (see [Currency Exchange](/wiki/currency-exchange)). The 0.5 point floor is the same in every currency, so it favours none of them, and it guarantees at least 0.25% APY (plus the bonus below).

| What | Value |
| --- | --- |
| Yield | Half of (prime rate minus inflation), with that difference floored at 0.5 points |
| Central bank deposit bonus | +0.25 points on central-bank-held savings, phased in over 8 turns |
| Accrual | Every turn: balance x APY / 48 |
| Credit to your balance | Every 12 turns (a game quarter) |
| Turns in a game year | 48 |
| Share cap | Interest accrues on at most 25% of the currency's whole savings pool per account |
| Prime rate at or below 0% | No interest |

Yields at a central bank with the full bonus:

| Prime rate | Inflation | Real rate | Savings APY |
| --- | --- | --- | --- |
| 4.0% | 0.0% | 4.0% | 2.25% |
| 4.0% | 2.0% | 2.0% | 1.25% |
| 8.0% | 6.0% | 2.0% | 1.25% |
| 14.0% | 13.8% | 0.5% (floor) | 0.50% |

Why is your interest so low? Almost always because inflation is close to the prime rate, which leaves the floor of 0.25% plus the bonus. A central bank chair who raises rates faster than inflation lifts your yield.

## A million in savings for a quarter

You hold 1,000,000 in savings. Prime is 4.0% and inflation is 2.0%, so the real rate is 2.0%, half is 1.0%, and the bonus makes 1.25%. Each turn you accrue 1,000,000 x 0.0125 / 48 = 260.42. After 12 turns the pot is credited: 12 x 260.42 = 3,125.04. That credit joins your balance, so the next quarter earns on 1,003,125.04. Interest compounds quarterly.

Amounts round to whole units for yen and to two decimals for other currencies. Accrued interest that is not yet credited is tracked and shown as "Accrued (uncredited)". Withdrawing mid-quarter does not pay it out early: it stays pending and is credited at the end of the quarter. Interest counts as taxable personal income when it is credited.

## The share cap

If the whole currency has 10,000,000 in savings and you hold 4,000,000, only 2,500,000 (25%) earns interest. The cap stops one huge account from farming almost the entire pool. Ordinary balances under a quarter of the pool never notice it, but do not park an outsized share of a small currency's pool in one account, because the excess earns nothing. The pool total used is last turn's.

## Moving cash in and out

Open the Savings tab on the Central Bank page for the currency you want to save in and move cash between your wallet and savings. Savings have no fixed term. A failed private bank can temporarily freeze cash-backed accounts during resolution. The tab shows your balance, lifetime interest, accrued but uncredited interest, an estimate for this turn, and the total savings in the currency.

![Savings tab showing APY, accrued interest, next credit turn and the open savings account button](/wiki-images/screens/savings-interest-savings-tab.webp)

Savings can be pulled out without you asking: the automatic payment on a [Line of Credit](/wiki/line-of-credit) withdraws from savings when your cash is short. In the other direction, savings deposits and bank reserves fund lines of credit, and the system lends at most 70% of them. Central bank savings interest creates new money, and savings flow dampens or stimulates inflation.

## When something else pays more

Keep an eye on the real rate, not the headline prime rate. A balance held at a private bank earns the rate quoted on the savings screen. Where the private bank holds the cash backing your account, it credits interest each turn from its own funds and can scale down the payment if reserves fall short. In currencies still on the older model, the central bank credits its base rate quarterly and the private bank pays the premium each turn. During resolution, cash-backed accounts can be frozen temporarily. Once settlement completes, the balance is available at the central bank. See [Private Banking](/wiki/private-banking).

Sovereign bond coupons are the prime rate plus a term premium and any credit risk spread, so a bond usually pays more than savings, but its price moves and it cannot be withdrawn at par on demand. See [Sovereign Bonds](/wiki/sovereign-bonds).

Live in every world, at the central banks of the 18 core countries with tradable currencies, including the Soviet Union and East Germany in the Cold War eras. Eurozone members share one euro account from 1999. The Eastern European central banks added in later eras do not offer savings. Exact rules: [Monetary system (design)](https://docs.lakesidegames.net/design/monetary-system-as-shipped.html)
`;
