export const electionsPlayerGuideContent = `# Elections: A Granular Player Guide

The elections UI has three levels: the country election board, the individual race page, and your campaign page. Each answers a different question. This guide explains what to read, what moves a race, and where national political influence fits.

## Results, maps and replay

In normal multiplayer mode, general-election returns update at half past the hour as well as during the main hourly turn, and so do state and regional primary counts once their ballot window has opened. Campaign budgets, action refresh and race deadlines stay on the main turn. A tick may be skipped while a turn is processing; faster returns do not mean another action allowance.

Presidential races offer a full-screen map with state and county views, campaign presence and a road-to-270 strip for Electoral College races. Open a state in the map to inspect its results and campaign options. Popular-vote views answer a different question from the Electoral College count.

For a finished presidential race with recorded weekly history, choose **Replay the campaign** above the map. Play or pause, or move the slider to a recorded week. Switch between electoral-vote leadership and popular-vote margin, and zoom into counties. Choose **Final result** to return to the concluded race. Replay follows stored campaign snapshots; it does not rerun the election or change its outcome.

## The three screens

### 1. Country election board

![Elections board with the office, state and stage filters and the election night summary](/wiki-images/screens/elections-player-guide-elections-board.webp)

Open **Nation > Elections**. The board covers the country you opened it from. Use the filters for state or region, office, primary stage and field size, and the toggles for close races and races that have not opened yet. The board is for finding a race and checking its phase. It is not the place to judge your detailed position.

Before entering, confirm that you are in the race's country and that declarations are open. Regional races generally require your home region. Nationwide executive races use country-wide eligibility and still enforce executive term limits. In a one-party state, you need an eligible party, and some executive offices are reserved for the ruling party.

You can hold only one active candidacy at a time. A race awaiting its final result can still block a new filing. A sitting US senator can seek re-election only in their current Senate class. A sitting Commons MP with a seat in the region must resign before entering a Commons by-election for that region. Check the entry panel for the race's remaining requirements and leave enough time and campaign funds for both phases.

### 2. Individual race page

The race page changes between primary and general phases.

In a **primary**, each party has its own contest. The page shows each candidate's standing, the cumulative ballot shares once the closing window has opened (delegate shares for president), the phase schedule, and links to campaign operations. The top count in each party advances.

In a **general election**, the page shows live votes, share, trends, persuasion drivers, and any regional or county map available for the office.

![A gubernatorial general-election page with live tally, persuasion drivers, trends, and county results](/static/wiki/player-guides/governor-general.png)

### 3. Campaign page

Presidential candidates switch the race page to **Campaign** mode. This is where you raise and spend funds, buy upgrades, run actions, assign a manager, and inspect the activity log. In every other race you act through your character's own Actions. The race page tells you where you stand. Campaign mode and your Actions are where you act.

## Primary phase: win your party first

State and regional primaries score your standing on four broad things:

1. alignment with the electorate;
2. alignment with your party;
3. favorability;
4. local political influence.

That standing sets your share of the ballots your party's registered voters cast each turn over the primary's closing window, and the cumulative count decides the nomination, so a lead you hold through the window beats one you seize on the last turn.

Presidential primaries are national. They use party alignment, your accumulated party influence, national political influence, and favorability, plus the Campaign Presence you have built state by state, and the nomination is settled by pledged delegates. The UI shows delegate projections because the presidential nomination is built state by state.

Practical primary checklist:

- Match the party and electorate before spending heavily.
- Build local political influence for a state race, early enough to hold the lead through the closing window.
- Build NPI, party influence and Campaign Presence for a presidential race.
- Check whether the contest is actually competitive. An uncontested nomination does not need a war chest.
- Do not read a projected primary lead as banked general-election votes. The general starts a different contest.

## General phase: read the live movement

General-election votes accumulate every turn. The early band carries 50% of the pool, the next 8-turn ramp carries 20%, and the final four turns carry 30%. A close race can move sharply at the end.

The most useful panels are:

- **Live tally:** votes already accumulated, not a one-time forecast.
- **Vote share:** your current share of the votes cast so far.
- **Persuasion drivers:** why one candidate is gaining on another among voters who can still move. Candidate support, policy alignment, money, incumbency, and coattails can appear here.
- **Trends:** whether your share or cumulative total is improving from turn to turn.
- **Regional results:** where the coalition is strong or weak.

If the headline share and the persuasion bars seem different, remember that persuasion drivers only describe the movable slice. Registration and party loyalty can keep most voters anchored.

## National political influence: why yours is low

National political influence, usually shortened to **NPI**, is accumulated national name recognition. The base decay is **1% of its current value every turn**, then you gain this turn's NPI. It never falls below 0.

Members of national governing parties and coalition partners lose local and national name recognition faster as government approval falls. Decay is **twice the base rate at 50% approval** and **three times the base rate at 0% approval**. Below 50% approval, governing parties also take a stronger favorability penalty based on their share of responsibility and how long they have held it.

At the base decay rate, NPI settles at **100 times your per-turn gain**. When you leave office, the position part of your gain stops and your NPI fades toward its new, lower level, losing half the gap in about 69 turns at the base rate.

Every turn your gain has two parts. The first comes from your local political influence:

| Local political influence | NPI per turn |
| --- | ---: |
| 0 | -0.5 |
| 25 | 0 |
| 50 | +0.5 |
| 75 | +1.25 |
| 100 | +2.0 |

Up to 50 the term is \`local political influence / 50 - 0.5\`. Above 50 it is \`0.5 + (local political influence - 50) x 0.03\`. Letting your home base fall below 25 costs national standing every turn.

You also receive the highest position bonus you qualify for:

| Position tier | NPI per turn |
| --- | ---: |
| National head of government or executive head of state | +2.5 |
| Vice president or deputy head of government, presiding officer (Speaker of the House, Bundestag President, NPC Standing Committee chair, Nigerian Speaker and Senate President, President pro tempore), House or Senate majority leader | +2.0 |
| Confirmed cabinet member, governor or minister-president, Supreme Court justice, central bank chair, House or Senate minority leader, CPPCC chair | +1.5 |
| National legislator, ceremonial head of state | +1.0 |
| Acting cabinet member | +0.75 |
| State or regional legislator | +0.5 |
| National party chair | +0.2 x (party organization / 50), at most +0.2 |
| CEO of one of the 10 largest listed corporations in its country by market cap, not on autopilot | +0.2 |
| CEO of any other listed corporation in the top half of its country by market cap | +0.05 |

A CEO only qualifies after running the same corporation for 12 turns. Running a corporation grants no extra actions.

Position bonuses do not stack with each other. You get your single highest tier, then the local-influence term is added. Party officers build Party Influence. A national party chair also earns NPI scaled by the party's national organization, reaching the top CEO rate at organization 50. Vice chairs, treasurers and state party chairs earn no NPI from party office. Party officers who also hold a qualifying public office earn that office's tier if it is higher.

The one exception is international leadership. Holding an international organisation's leadership seat (Secretary-General or equivalent) adds **+1.0** on top of your domestic tier.

Some equilibrium examples, with local political influence around 30 (+0.1 per turn):

| Role | Gain per turn | NPI settles near |
| --- | ---: | ---: |
| National head of government | 2.6 | 260 |
| National legislator | 1.1 | 110 |
| State legislator | 0.6 | 60 |
| No office | 0.1 | 10 |

## Where NPI goes

NPI is both a score and a spendable political resource.

- Presidential primaries use it as one part of nomination strength.
- Presidential general elections use it for national reach.
- Some party and leadership systems rank or weight candidates with it.
- Proposing legislation can spend it.
- Moving to another country resets it to 0. Moving within the same country keeps your NPI but resets your local political influence, which drops your per-turn gain to -0.5 until you rebuild it.

For ordinary policy, subsidy, and union-law bills, the provision ladder is:

| Charged provisions | NPI paid when proposed |
| --- | ---: |
| 1 | 5 |
| 2 | 15 total |
| 3 | 30 total |

If the bill is enacted, the game refunds the recorded proposal NPI cost to the sponsor. If it fails, the cost stays spent. There is no extra NPI profit on enactment: you receive the amount recorded on the bill back. Tariff provisions are excluded from this NPI ladder.

So a sudden 30-point drop after proposing a three-provision bill is expected. It is not passive decay, and it is not an election penalty.

## What actually moves votes

### Reach

Local political influence determines how much of a state electorate a candidate reaches. Presidential races use NPI for national reach. Influence has diminishing returns, so moving from very low to adequate matters more than adding the same amount at the top.

### Appeal

Policy distance is measured per demographic group. Being close to one bloc can cost you with another. Use the demographics and polling pages to see where your coalition is coming from.

### Favorability and support

Favorability is broad approval. Candidate support is short-term campaign mood. Both matter, but they are not interchangeable with influence: a popular candidate still needs reach, and a famous candidate can still repel voters.

### Party organization and registration

Party organization helps turn alignment into votes. Registration makes the party's own voters harder for opponents to persuade. These are structural advantages that campaign spending cannot instantly replace.

### Money

Money funds campaign actions and upgrades, and recent spending also counts directly: the Money persuasion driver compares how much each side has spent lately. Money sitting in a treasury scores nothing. Spend it on the weakest link the race page exposes.

## Why you can win the primary and lose the general

A primary and a general score different things in different electorates.

- **Who votes.** The primary electorate is your party's registered voters. The general electorate is everyone registered in the state, including voters who dislike your party.
- **What is scored.** A state primary rewards alignment with the state and the party (40 points), favorability (35) and influence (25). The general multiplies appeal to each voter group by reach, approval and your party's organization, and your rivals have spent the primary building their own coalitions.
- **When it counts.** Primary ballots count over the closing stretch of the primary. General votes count over the whole general, with the last 4 turns carrying 30%.

So a candidate who matches the party base but sits far from the state's swing groups can win the nomination and still lose. Run a Full Poll as soon as the primary ends and read [Primary vs General Tactics](/wiki/primary-general-tactics).

## Which stat should I raise first?

It depends on the race.

- **State primary:** favorability is the largest single part (35 points). Alignment adds up to 40 but splits into 25 for the state and 15 for the party, and political influence is worth 25 on a square-root curve.
- **Presidential primary:** alignment (40), favorability (25), party influence (20, and it keeps paying above that for very high party influence) and national reach (15). Party chairs get no special multiplier in presidential primaries, so a chair loses when favorability and alignment are weaker than a rival's.
- **General:** favorability scales every vote you win, then reach (influence), then party organization.

## A turn-by-turn routine

1. Open the race page after each turn.
2. Check phase and turns remaining before reading anything else.
3. Compare share and trend, not just raw votes.
4. Select yourself and your nearest opponent in Persuasion Drivers.
5. Identify one weak driver you can actually change.
6. Act through your Actions, or the campaign page in a presidential race.
7. Recheck after the next turn instead of spending several turns blind.
8. Save resources for the final four turns when the race is close.

## Where to go next

- [Election Mechanics](/wiki/election-mechanics): how the phases and vote math work.
- [Primaries](/wiki/primaries): declaration, scoring, and nomination tactics.
- [General Elections](/wiki/general-elections): vote accumulation and closing turns.
- [Political Operations](/wiki/political-operations): Campaign Presence in presidential races.
- [Nominating Convention](/wiki/nominating-convention): how a presidential nomination without a majority is settled.
- [Running Mate Surrogate Campaigning](/wiki/running-mate-surrogate): what a running mate can do in the general.
- [Vote Factor Ledger](/wiki/vote-factor-ledger): why each presidential candidate has the votes they have.
- [Live Election Results](/wiki/live-election-results): the results page and replay.
- [Campaign Manager](/wiki/campaign-manager): every campaign control.
- [Glossary](/wiki/glossary): terms such as NPP and NPI.
- [Polling](/wiki/polling): quick and demographic polls.
- [Demographics & Targeting](/wiki/demographics-targeting): appeal by voter group.
- [Campaign Strategy](/wiki/campaign-strategy): advanced spending and timing.

Some elections only run in certain eras and countries. Last checked 2026-10-29, version 1.18.0
`;
