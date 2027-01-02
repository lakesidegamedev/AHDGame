export const policyEffectsContent = `# Policy Effects

Pass a law today and the numbers will only start to move tomorrow. A policy does not move a metric instantly: it moves the metric's target, and the metric closes the gap a little every turn. A strong law starts working at once but takes about two days of real time to show most of its effect, so pass it well before the election you want it for.

## Two active law systems

Countries use one of two main law systems depending on their catalog.

### Five-choice reviewed laws (US, CA, IE, independent SCO/WAL)

Each law family has five named options ordered from \`far_left\` to \`far_right\`, and eligible US federal laws also offer a "Leave it to the States" option.

1. **Points from full pressure.** A unit of normalized policy pressure moves a measure by 30 condition points on the 0 to 100 scale.
2. **Diminishing returns instead of a hard cap.** Pressure counts in full up to 0.8 and tapers smoothly after that. Even when many laws push a crowded measure in the same direction, one more law still adds something rather than hitting a dead stop.
3. **Budget funding and delivery.** Program laws take effect through the annual budget round and their overseeing agency's delivery capacity. Repealing and re-enacting a law reopens its program.
4. **Direct game-rule levers.** Five law families also change a real simulation rule relative to the law the country started with, phasing in over up to 24 turns (one game half-year):
   - **Customs (L07):** import shipping cost multiplier (up to 20% higher or lower).
   - **Trade and export promotion (L56):** export shipping cost multiplier (up to 20% lower or 10% higher).
   - **Competition and market entry (L05):** monopoly charge multiplier on dominant companies.
   - **Work and wage standards (L04):** national wage floor as a share of median pay.
   - **Armed-forces readiness (L48):** shifts the readiness level armies settle at by up to 6 points.
5. **Spending-only laws.** Diplomacy and foreign aid (L54) sets how much the foreign service receives and does not move any national measure.

### Level 0 to 4 law book (UK, JP, DE, RU, DD, CN)

In these countries, each program law has a level from 0 (fully repealed) to 4. An enacted [bill](/wiki/bills-legislation) that changes a law's level starts the metric moving toward its new target each turn (one real hour).

1. **Points from the law book.** A law aimed at one metric adds 12.5 points to that metric's target per level, so a full swing from level 0 to level 4 is worth 50 points. A broader law touches multiple metrics at 5 points per level times each target's weight. Some laws include negative-weight trade-offs, where raising the law lowers a secondary metric. National laws apply in full to every region. A regional law adds half its points, and only in its own region.
2. **Full department capacity (UK and JP).** Laws in the UK and Japan no longer lose strength for sharing a department with other laws. Existing scores were rebased so current numbers did not jump when capacity changed.
3. **The region's own starting point.** Each region keeps the part of its score that its laws do not explain, so a region that starts above or below the law book stays above or below it.
4. **Bends from the rest of the game.** The state of the economy, the services the government actually funds, cabinet work, strikes and living conflicts each bend the target up or down a little.
5. **One step toward the target.** The metric closes 4% of the remaining gap every turn, and always at least 0.01 points, so a small gap does close instead of crawling forever.

The target is kept between 0 and 100. Policy moves scores like public safety, health and education each turn, starting from the values held in [National Metrics](/wiki/national-metrics).

![Per-turn pipeline from active laws to a weighted target, pull toward the target, direct push, drift to baseline and clamp.](/wiki-images/diagrams/policy-effects-turn-pipeline.svg)

Slow movement keeps one bill from rewriting the country overnight, and it gives opponents time to answer. A law that is repealed takes its points off the target, so its effect fades out rather than snapping back.

## How long until it shows

| Item | Value |
| --- | --- |
| Gap closed per turn | 4%, and at least 0.01 points |
| Half-life of the gap | About 17 turns, about a third of a game year, about 17 real hours |
| Turn length | 1 real hour; 48 turns = 1 game year = 2 real days |
| Full pressure scale (five-choice laws) | 30 condition points per unit (tapered above 0.8) |
| Direct lever phase-in (five-choice laws) | Up to 24 turns for a full swing |
| Target shift per level, one-metric 0 to 4 law | 12.5 points (50 points from level 0 to level 4) |
| Target shift per level, broader 0 to 4 law | 5 points times the weight (positive or negative) on each metric |
| Regional 0 to 4 law | Half strength, own region only |
| Population shift from a max-strength law | Up to 0.1% of a group per turn |

The one formula that matters: \`new value = current + (target - current) x 0.04\`.

Take a one-metric 0 to 4 law raised by one level, so its target moves by **12.5 points**. The metric gets there like this:

| Turns since enactment | Real time | Share of the gap closed | Metric has moved |
| --- | --- | --- | --- |
| 12 | half a day | 39% | 4.8 |
| 24 | 1 day | 62% | 7.8 |
| 48 | 2 days | 86% | 10.7 |
| 121 | about 5 days | 100% | 12.5 |

Expect the first visible move within the first few turns, and most of the effect within about two days of real time. Pass the law early if you want to see it before the next election, and remember a regional 0 to 4 law is half as strong in its own region as the same law passed nationally.

### Countries without a law book

Laws in other countries work on the older option ladder. When such a bill is enacted, a law aimed at a metric gives that metric a one-off shift of 0.5 in the chosen direction, and on the political scores that shift moves the equilibrium for good rather than fading.

Regions of a country with no political board at all still run the oldest model: the metric closes about 0.72% of the gap to its policy target each turn (time constant 139 turns, half-life about 96 turns or 2 game years), the strongest option on a weight 1 law moves the target by 12 points, some options add a small flat push of up to about 0.06 per turn, and a metric slowly returns toward its baseline when no law pushes it.

\`\`\`wiki-chart
policy-effect-over-time
\`\`\`

In that older model some effects also fade as the economy adjusts. A target with an adaptation half-life keeps only \`0.5^(turns / half-life)\` of its effect. With a half-life of 24 turns, 25% remains after 48 turns; with 48, 50% remains; with 96, about 71% remains.

\`\`\`wiki-chart
policy-adaptation-decay
\`\`\`

## Reading and changing the current laws

- **Check before you vote.** Each provision on a bill shows where its option sits on the two axes (economic left to right, social progressive to conservative). On laws with trade-offs, a red downward arrow means raising the law lowers that secondary metric.
- **Read the current picture.** The **National Policy** page lists all national policies by domain with the current option. The **Laws & Policy** tab on a state page shows the state's own laws. Your character profile shows your personal positions, which are separate from enacted law.
- **Stack different laws.** Laws on different legislation types that target the same metric add together (subject to diminishing returns on five-choice laws).
- **Replace a law.** Enacting a bill on the same legislation type in the same place overwrites the old record, and the metric starts moving toward the new target. Two opposing bills on the same type do not cancel: the last one enacted wins. Subsidies, embargoes and union bans have explicit repeal provisions (see [Bills & Legislation](/wiki/bills-legislation)).
- **Be patient.** Policy is a slow lever.

![National Policy page listing statutes grouped by domain with their enacted dates](/wiki-images/screens/policy-effects-national-policy.webp)

Two policy scales are in play, and they are not the same thing:

| Level | Scale | What it drives |
| --- | --- | --- |
| Character positions | -5 to +5 | Electoral appeal to demographic groups |
| Enacted law | Five-choice reviewed options, level 0 to 4, or a graded ladder | Per-turn metric effects and direct levers |

Voting on a bill can also nudge your own positions (see [Voting & Whips](/wiki/voting-and-whips)).

## Effects on people

Active laws also shift the make-up of demographic groups (see [Demographics](/wiki/demographics)): up to 0.1% of a group's population per turn at full strength, and group leanings by up to 0.035 per turn, with a cap of 1.5 total from the seeded baseline. This builds over game years. Changing conditions in turn feed how people judge the government (see [Government Approval](/wiki/government-approval)).

## Why a metric did not move

- The bill was not enacted yet, or it was signed but the first turns have only started to close the gap.
- The law is spending-only (such as Diplomacy and foreign aid, L54) or has no weight on that metric.
- A five-choice program law is waiting for funding from the annual budget round or has low agency delivery.
- Another law pulls it the other way, diminishing returns softened a crowded measure, or the economy, funded services or unrest bend the target back.
- The law was passed regionally, so a 0 to 4 law counts at half strength and only in that region.
- The metric is a computed budget figure. Those follow the budget, not policy (see [National Budget](/wiki/national-budget)).
- The law does not exist yet in the current era.

Live in every world. The US, Canada, Ireland, and independent Scotland and Wales use the five-choice reviewed system; the UK, Japan, Germany, Russia, East Germany and China use the 0 to 4 law book; other countries use the older option ladder. Which laws exist depends on the era, so a law cannot be passed before its time.

Last checked 2027-01-02. Exact rules: [Policy system design page](https://docs.lakesidegames.net/design/policy-system.html)
`;
