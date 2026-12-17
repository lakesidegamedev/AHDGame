export const corporateRAndDContent = `# Corporate R&D & Tech Trees

Research is the one place a corporation can turn money into technology upgrades, and it is slow: you fund a daily budget, wait for a score to build, then spend that score and cash on a node. The payoff is bonuses to plant output, building costs, input and wage costs, and protection from tariffs and dominance penalties. The score also drives random innovation breakthroughs and is the biggest ingredient in [Output Quality](/wiki/output-quality).

## Funding the score

Set a daily **R&D budget** in the Budget section of the **CEO Office** tab. Each turn your budget adds to your score and the score decays by 3%. New score = 97% of the old score + (1.2 + 0.78 x ln(1 + budget / 100,000)) x a diminishing factor of 100 / (100 + score + the part of the score above 100). With no budget, nothing is added. While a product line or media slate is in development, it takes up to half of the R&D budget each turn until it is paid for, and the rest still builds the score. R&D spending counts toward the **150% overhead cap** alongside marketing, logistics and CEO salary.

| Rule | Value |
| --- | --- |
| Starting R&D Score | 0 |
| Base gain with any budget | 1.2 per turn, plus 0.78 x ln(1 + budget / 100,000) |
| Decay | 3% of current score per turn |
| Diminishing returns | Gain falls as score rises; halved at score 100, and falls faster above it |
| Node score cost | Set by decade: 5 (1940s), 6, 8, 11, 13 (1979), 18, 24, 30, 38 (2019), 48 (2029), 60 (2039), 75 (2049) |
| Specialization cost | 2 times the decade cost; capstones 3 times |
| Node cash cost | Value of the node over one game year, or 5% of daily revenue for nodes with no running value |
| Overhead cap | R&D, marketing, logistics and CEO salary together cannot exceed 150% of daily revenue |
| Breakthrough roll | Every 6 turns, chance = score / 200 (capped at 100%) |
| Caps on node effects | Plant output 12%, input efficiency 30%, growth cost 50%, labour cost 50%, dominance shield 60% (50% once strength upkeep is on) |
| Wage morale | R&D spend counts up to 15% more above baseline wages, up to 15% less below |

| Property | Value |
| --- | --- |
| Starting score | 0 |
| Decay per turn | 3% of current score |
| Diminishing returns steepen above | Score 100 |

\`\`\`wiki-chart
rd-score-by-budget
\`\`\`

You fund R&D at ₳100,000 per day. Each turn adds 1.2 + 0.78 x ln(2) = 1.74 before diminishing returns. Your score reaches about 23 after 20 turns and 38 after 60, and settles near **41**, where decay (3% of the score) cancels gain. A 2019-decade node costs 38 score, so at this budget you can afford about one node, then wait for the score to refill.

Raising the budget to ₳1,000,000 per day settles near **63**, enough for one node with a good buffer. The gain from the budget is logarithmic, so ten times the money buys about 50% more score. Spend on research until it is no longer the cheapest way to raise your Output Quality, then switch to wages or operations.

Worker morale also nudges efficiency: paying wages above baseline makes your R&D spend count for up to 15% more, and paying below baseline makes it count for up to 15% less. See [Labour & Wages](/wiki/labour-and-wages). The score runs down 3% a turn if you stop funding it.

## Reading the Tech tab

Every private corporation has a **Tech** tab listing research nodes organized by **decade tier**. The world's current calendar year (derived from the active era preset plus elapsed game years) determines which decade you research. Decades before the current one show as baseline research: a corporation founded after them gets the main nodes of both lanes free, and their specializations can no longer be researched. Future decades open when the clock reaches them. A world that starts in 2019 researches the 2019 tier and every later one; a 1953 start begins at the 1950s tier and walks the rest of the tree over decades. The last tier, 2049, opens in 2049 and stays current from then on.

The **2039 tier** centers the Corporate lane on agent-run operations, automated compliance and supply networks that survive disruption. Its Sector lanes unlock new production methods: grid-scale storage and advanced fission for energy, direct air capture for chemicals, biofoundries for healthcare, humanoid robotics for manufacturing, agentic services for technology, cellular agriculture, printed mass timber for construction, drone swarms for defense, orbital constellations for telecommunications, orbital logistics, and personalized media for both media types.

The **2049 tier** is the speculative frontier. Its Sector lanes unlock five breakthrough methods: commercial fusion for energy, space resources for extraction, gene therapy at scale for healthcare, autonomous districts for real estate and neural interfaces for technology. A breakthrough needs more than the calendar and your own unlock node: every corporation in that sector together must have spent enough R&D points on research from the 2039 tier onward. A sector that researches hard gets its breakthrough early in the tier; one that does not may wait years or never get it.

**Frontier programmes** keep research useful after the last tier. Once you own all nine core technologies of the 2049 tier in your committed lane, you can fund repeatable programmes for your primary sector: each one adds 0.4% plant output or cuts plant inputs by 0.6%, costs 15% more R&D points than the one before, and stays inside the usual plant output and input caps. Programme effects never expire.

**Retired methods.** Some old methods retire at a tier: conventional coal-heavy power in 2039 and combustion-engine vehicle lines in 2049. From then on no new site can start on them and no sector can switch to them. Sites already running them keep going, but their inputs cost 1.5% more for each year since retirement, up to 15%. Switching a retired site to one of its named successors (advanced fission, wind, solar, gas-fired or hydroelectric for power, electric or autonomous vehicles for car makers) costs 60% less than a normal retool. AI-run companies convert their own sites automatically.

**Build time and downsides.** No late-tier method is free. Every method from the 2039 and 2049 tiers lists what it needs, how long a site takes to build and a plain-words downside. When you switch a sector to one:

- **The old method keeps running while the new one is built.** The sector stays on its old method until the build time is nearly up, then the usual 12-turn phase-in starts, so the new method is fully online after the full build time (48 turns is one game year).
- **Cancelling during the build is free.** The sector goes back to its old method at once and nothing more is charged.
- **The downside is a one-off bill.** Adopting the method adds a charge, as a share of the sector's daily revenue, on top of the normal retooling fee (25% of daily revenue). Waivers on the retooling fee, such as the free retool into a scarce resource, do not cover it.

| Method | Build time (turns) | One-off charge (share of daily revenue) | Downside |
| --- | --- | --- | --- |
| Fusion (commercial) | 240 | 60% | Heaviest capital and licensing bill |
| Space resources | 240 | 50% | Launch dependency, returns arrive after years |
| Advanced fission | 192 | 50% | Four-year build, heavy licensing and safety bill |
| Autonomous districts | 144 | 40% | One failure hits a whole district |
| Humanoid robotics | 120 | 30% | Heavy electronics and rare earths, displaced workers raise unemployment |
| Direct air capture | 120 | 30% | Very high energy draw, earns little without a carbon price |
| Gene therapy at scale | 120 | 40% | Failed trials are written off |
| Autonomous deep mining | 120 | 40% | A failed shaft is a total write-off |
| Grid storage | 96 | 20% | Media wear out, no base load |
| Neural interfaces | 96 | 35% | Privacy backlash risk |
| Cellular agriculture | 96 | 25% | High energy and chemical inputs, farm lobbies resist |
| Orbital logistics | 96 | 35% | Scarce, costly launches |
| Solid-state vehicles | 96 | 35% | Costly cell lines |
| Biofoundry | 72 | 30% | Biosafety incidents hit hard |
| Drone swarms | 72 | 30% | Exposed to export controls |
| Printed mass timber | 72 | 20% | Needs a steady timber and chemical supply |
| Agentic services | 48 | 15% | Compute grows with scale, more layoffs |
| Agentic property operations | 48 | 20% | Tenants resist automated management |
| Personalised media | 36 | 20% | Privacy complaints and regulatory exposure |
| Agent asset management | 36 | 20% | A model error hits every client at once |
| Agentic storefronts | 36 | 15% | Thin margins as rivals copy it |

Plan around the build time: a sector switched to fusion makes nothing new for five game years. The four methods that replace workers (humanoid robotics, agentic services, autonomous factory and autonomous freight) also pay the [automation levy](/wiki/automation-levy) in countries that charge one.

Each decade forks into two **lanes**:

| Lane | Scope | Contents |
| --- | --- | --- |
| **Corporate** | Shared across all sector types | Business functions: automation, analytics, marketing, logistics, etc. |
| **Sector** | Unique to your corporation's primary type | Specialist methods for energy, manufacturing, technology, extraction, and so on |

You **commit to one lane per decade** on first unlock. The other lane locks until you **abandon** that decade, which removes every node you unlocked in it, reverses their strength grants and refunds no score or cash. Corporate-lane effects apply to all your sectors at half strength. Sector-lane effects apply only to your primary sector type, at full strength.

Reaching the end of either branch in your lane opens a final **specialization tier** for that decade:

| Specialization | Focus |
| --- | --- |
| **Scale** | Lower input, wage, and expansion costs |
| **Premium** | More plant output and marketing strength |
| **Resilience** | Protection from dominance penalties and tariffs, plus cheaper expansion |

You may complete exactly one specialization per decade. Choosing one locks the other two. Switching requires abandoning that decade and giving up its lane-specific and specialization progress. Specializations cost twice the decade's base research cost (capped at 80 R&D), and their capstones cost three times the base cost (capped at 95 R&D). The final specialization decides whether that decade favors scale, premium output, or resilience.

## Buying a node

Each node has a dual cost:

- **R&D Score**: spent from the corporation's accumulated score.
- **Cash**: priced by what the node is worth to your corporation. For nodes that save money or add profit on your running plants, the price is the estimated per-turn value times one game year, so every corporation waits about the same time for a node to pay for itself. Nodes with no running value (build discounts, shields, strength grants, production methods) cost 5% of daily gross revenue. A minimum cash price, scaled to the era, applies to every node so tiny corporations cannot unlock nodes for R&D score alone.

Additional gates:

- **Decade reached**: the world clock must have entered the node's decade.
- **Prerequisites**: earlier slots in the same lane must be owned.
- **Method unlocks**: some sector nodes unlock new operating strategies that stay locked until researched.

Unlocks are atomic: insufficient R&D or cash rejects the purchase, and lane commitment is enforced so you cannot buy both Corporate and Sector tracks in the same decade without abandoning first. Unlocking spends the score immediately; the budget keeps refilling it for the next node. Every main node in a decade costs the same score, while specializations cost double (up to 80 R&D) and capstones triple (up to 95 R&D), so fund R&D before an unlock push, not after.

## What nodes do

Tech nodes stay owned until you abandon their decade or switch your primary type (a switch drops sector-lane nodes, with no refund, and keeps corporate-lane nodes), and their bonuses stack with normal sector modifiers. Running plant effects (output, input, labour and commodity changes) only apply while the node's decade is the current or previous one; older nodes show as expired. Build discounts, strength grants and strategy unlocks do not expire:

- **Plant output** increases (more output from your plants, capped at 12% in total)
- **Marketing** or **logistics** strength grants
- **Growth cost** reductions
- Input-cost, wage, and output changes. Automation nodes can cut labour cost by up to 50% (see [Labour & Wages](/wiki/labour-and-wages))
- Protection from tariff and dominance penalties
- **Strategy unlocks**: gates advanced operating strategies behind research

Under the plants system, the common ones work like this:

- **Capacity build cost** (growth cost reduction): discounts what you pay to build capacity, and shortens construction by 60% of the same percentage. A 20% discount means 12% faster builds. The total discount is capped at 50%.
- **Plant output**: raises every output rate of the sector's plants, which lifts both revenue and the supply you put on the market. This effect also replaces the old profit-margin and sale-price bonuses. Capped at 12% in total.
- **Market-dominance toll** (dominance shield): once you hold a dominant share, new capacity costs extra. The shield removes that percentage of the extra, but not the separate toll for producing a large share of world demand for a commodity. It does nothing while you are below the dominance threshold. Capped at 60%. Once strength upkeep is on, the shield caps at 50% and only counts nodes from the current and previous decade.
- **Logistics strength**: eases the sprawl penalty above the sector threshold, and cuts your freight bill and the landed-price surcharge on inputs bought from other states, by up to 40% at a strength of 200. See the [Logistics guide](/wiki/logistics-guide).

## Breakthroughs

Separately from the tree, every **6 turns** the game rolls for a **breakthrough**:

\`\`\`
probability = min(1, rdScore / 200)
\`\`\`

| R&D Score | Chance per 6-turn window |
| --- | --- |
| 100 | 50% |
| 200 | 100% |

On success, one sector receives a permanent **boost** (2-10% for regular corps, 1-10% for extraction). Regular corps get a random sector; extraction corps get the sector whose output is most capacity-constrained. Under the plants economy the boost arrives as free plant capacity rather than revenue. Extraction corps also gain permanent **state resource capacity** in states that track it. Breakthroughs notify the CEO in-game. Trees give targeted power, and breakthroughs add random sector growth on top.

Applies to private corporations in any world with tech trees switched on (the default); state-owned corporations have no Tech tab, and command economies allow no private corporations. Last checked 2026-11-10, version 1.20.0. This system has no separate design page yet.
`;
