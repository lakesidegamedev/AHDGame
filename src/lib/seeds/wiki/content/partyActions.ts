export const partyActionsContent = `# Party actions

A party that never spends its Political Strength wastes its income: once the reserve hits the cap, anything extra is lost. A party has its own money and its own power, separate from yours, and its leaders ([Party Leadership](/wiki/party-leadership)) choose how to use them: growing organization, boosting turnout, steering NPPs, deciding who runs.

## Money and power

**Treasury.** Money from member taxes (see [Party Membership](/wiki/party-membership)). A national treasurer sets the national rate and a state treasurer the state rate, each from 0% to 33% of members' income. Treasury pays for Build Org clicks, budgets and NPP work.

**Political Strength (PS).** The reserve spent on party actions, mainly [Build Org](/wiki/party-organization), where PS and money pay for each click. It comes from two streams: a flat trickle of **20 PS per turn** for a national party and **5 PS per turn** for a state party, and an optional treasury investment set by the chair, vice chair or treasurer (for a state party, its chair, vice chair, treasurer or the national chair), which buys up to **20 PS per turn** (in the US, ₳12,500 per PS nationally and ₳6,250 per PS for a state). Stock stops at the **cap**; extra is lost.

\`\`\`wiki-chart
state-ps-reserve
\`\`\`

**NPP Action Points.** A separate pool for managing NPPs, spent only on NPP work.

Spending PS in one state makes the next spend there dearer by 1 PS, until the total cost of a spend reaches 8, and the extra falls by 3 each turn. Other states are unaffected, so space out Build Org clicks in one state to keep the ladder low.

![Resource flow from member taxes into the treasury, the treasury into Political Strength, Build Org and budgets for GOTV, suppression and registration, and NPP Action Points into NPP management.](/wiki-images/diagrams/party-actions-resource-flow.svg)

A state party in the US holds 30 PS, which is the cap, and 5 PS arrives each turn. The state chair clicks Build Org four times in one turn: 1, 2, 3, 4 PS, so **10 PS** and about **₳28,100** (₳2,813, 5,625, 8,438, 11,250 in an average-size state). The reserve falls to 20. The ladder is at 4, and next turn it drops to 1. The chair now holds 25 PS, still below the cap. A party that never spends sits at 30 and wastes its income.

## Major and Minor

Every party is **Major** or **Minor**, shown as a badge on its page. The tier sets the PS cap, and it is part of the party record in [Political Parties](/wiki/political-parties).

- New custom parties are Minor. Their national PS cap is **100, plus 10 for each region where they hold at least 20% Org**, and never above the Major cap.
- A Minor party that reaches **20% Org in a third of a country's regions** becomes Major (a quarter in the UK, which means 3 of 12). In the US that is 17 of 50 states.
- A Major party that falls **below 10% Org in two thirds of regions** gets a warning and a countdown. If it has not climbed back to the Major threshold after **240 turns** it drops to Minor.
- The historic governing parties start Major. In one-party states the ruling party is always Major.

| Item | Value |
| --- | --- |
| Passive PS per turn | 20 national, 5 state |
| Treasury-bought PS | Up to 20 per turn |
| National PS cap | 280 (Major); 100 + 10 per earned region (Minor) |
| State PS cap | 30 (7.5 if the state party has no player members) |
| Ladder: extra PS cost per spend in one state | +1, total cost capped at 8; falls 3 per turn |
| Region earned / lost | At 20% Org / below 10% Org |
| Demotion grace | 240 turns |
| NPP Action Points: cap | National 160 Major / 80 Minor; state 40 Major / 20 Minor |
| NPP Action Points: regained per turn | National 16 / 8; state 4 / 3 |
| Cost of one NPP management action | 1 NPP Action Point plus a treasury fee |
| Cost to recruit an NPP | 5 NPP Action Points plus ₳50,000 (US) |
| Budget percentages (GOTV, suppression, registration) | 0% to 25% of revenue each |

## Budgets

Budgets are set once as a percentage of the party's income and then run every turn. The chair, vice chair or treasurer sets them; the national chair can too.

- **GOTV (Get Out The Vote).** Raises turnout of one voter group you pick (a category such as age, or a group within it). The closer that group sits to your party's positions, the more turnout each ₳ buys.
- **Suppression.** Lowers turnout of a voter group you pick. It uses the same ideology fit as GOTV, so it bites hardest on groups close to your party's positions and weakest on groups far from them. No party is shielded from it; see [Party Leadership & Authority](/wiki/party-leadership-authority).
- **Registration drive.** Registers a few voters to your party, drawn from the unregistered pool first, then independents, then parties registered above their Org, at most **0.1 percentage points per state per turn**. Registration also drifts toward your Org on its own, slowly.
- If the treasury goes negative, every budget percentage is reset to 0% and has to be set again.
- The old Org-building budget is gone. Build Org is now a click that costs PS and money.

Registration also grows through passive drift toward regional Org. A party with positive Org and registration below both its Org and 5% gets extra drift when it has a local member, active NPP or officeholder. The extra starts at up to 0.01 percentage points per turn at zero registration and tapers to zero at 5%. It cannot carry registration past the Org target or 5%. Available voters limit the gain, and ordinary registration decay still applies. This applies across countries and is separate from the funded registration drive.

For example, a party with 10% Org and 2.5% registration has a local member. Its extra drift can add 0.005 percentage points that turn before limits and decay.

GOTV and suppression change the turnout of the voter groups described in [Demographics & Targeting](/wiki/demographics-targeting).

## Steering NPPs

| Action | Who | Cost | Effect |
| --- | --- | --- | --- |
| Boost Favorability or Political Influence | National chair, vice chair or campaigner; state chair or vice chair | 1 NPP Action Point plus a fee (₳5,000 in the US) | Raises that stat on a same-party NPP, subject to diminishing gains and caps |
| Strengthen Loyalty or Improve Cooperation | Same | 1 NPP Action Point plus a fee (₳12,500 in the US) | Raises loyalty or lowers stubbornness within the stat limits |
| Relocate an NPP | National leaders | 1 NPP Action Point | Moves the NPP to another home state |
| Recruit an NPP | Chair or vice chair, national or state | 5 NPP Action Points plus ₳50,000 (US) | Creates a new party NPP, within the party's NPP capacity |
| Slate | National or state chair and vice chair | No cost | Assigns a same-party NPP or player to a race |
| Whip | See [Party Leadership](/wiki/party-leadership) | Free | Directs NPPs on bills, leadership votes and other floor votes |

The four stat actions apply their effect once the target and payment pass validation. Recruitment and management spend resources to add and steer NPPs; see [NPPs Overview](/wiki/npps-overview).

**Slate: getting NPPs to run.** Assign a same-party NPP to a race on the Slate board ([Party Slate](/wiki/party-slate)). The NPP accepts if its loyalty is at least 40 and its stubbornness is at most 70, which is why the loyalty and cooperation actions change whether a slated NPP is likely to accept. State and regional leaders get 5 points of leeway on each. The board shows "Likely to Accept" or "Likely to Decline" before the turn, then "Accepted" or "Declined" after. NPP entry is covered in [NPP Elections](/wiki/npp-elections).

**State legislature NPPs.** NPPs do vote on state and regional bills, and state chairs and vice chairs can whip them. Whips add pressure at no cost; see [NPP Behavior](/wiki/npp-behavior).

Check the demotion countdown if you are Major and slipping below 10% in many regions.

Live in worlds and countries with parties; worlds started with no parties have no NPPs. Prices shown in ₳ are for the US and scale to each country's currency. Last checked 2026-12-01, version 1.20.0. Exact rules: [Party Influence design page](https://docs.lakesidegames.net/design/party-influence.html) and [Party Building design page](https://docs.lakesidegames.net/design/party-building.html)
`;
