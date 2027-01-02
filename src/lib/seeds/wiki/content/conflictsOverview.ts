export const conflictsOverviewContent = `# Conflicts & the Military System

No single player can run a war here. Your **parliament votes for it**, your **treasury pays for it**, your **generals fight it**, and your **foreign minister eventually negotiates out of it**, all on the same hourly clock as the rest of the game.

This page is the map. Every other page in the military category zooms in on one box of the chain below, so the numbers live there, not here.

## Unit, general, command, conflict

Almost every mistake new players make comes from not understanding this one chain:

\`\`\`
Unit  →  General  →  Command  →  Conflict
\`\`\`

Read it right to left and it says: *a conflict is fought by commands, a command is led by generals, and a general brings the units assigned to them.*

Read it left to right and it tells you what to actually do:

1. **A unit** is assigned to **a general** by the Secretary of Defense (or your country's equivalent).
2. **A general** belongs to **a Command**, and is posted to **a Conflict** by that Command's **Commanding General**.
3. **A unit follows its general.** You never move a unit to a front directly. It is at whatever front its general is posted to, and it goes home the moment that general is unposted.

That last rule is the one that surprises people. There is no "send this division to Korea" button. There is "assign this division to General Ward", and separately "post General Ward to the Manchurian Front". The division arrives because Ward did.

A unit with no general sits in **reserve**, the homeland garrison. Reserve is always a valid place to be; every other location is a live conflict.

![Chain from unit to general to command to conflict with who acts on each link, plus the four steps of each war turn.](/wiki-images/diagrams/conflicts-overview-chain-of-command.svg)

## What a conflict is

A **conflict** is a first-class battleground created during play. The world starts with **none**. There are no pre-seeded wars waiting on the map at a 1953 or 1979 reset: every conflict on the board was started by a player declaration, a world event or an admin.

Each conflict carries:

| Field | What it means |
| --- | --- |
| **Number** | Its public address. Conflict #3 lives at \`/world/conflicts/3\`. Numbering restarts at 1 each iteration. |
| **Host country** | Whose soil is being fought over. The host is not necessarily a belligerent: a proxy war is hosted in a country neither side is. |
| **Side A / Side B** | The two rosters of belligerent countries. Countries join and leave rosters as the war widens or as they make separate peace. |
| **War goal** | What the war was declared *for*. Peace terms negotiate against it. |
| **Control** | The share of the host's territory each side holds. This is the war's scoreboard. |
| **Region & terrain** | Derived from the host country. Terrain shapes how the fighting goes. |
| **Status** | Active, escalating, winding down, terms pending, or resolved. A war whose front has run to a pole sits at *terms pending* while the victor names a settlement; see [Peace, Indemnities & Truces](/wiki/peace-and-truces). |

A resolved conflict keeps its page until the world resets. That is the point of the numbering: conflict #1 stays a historical record for the rest of the iteration, browsable long after the shooting stops.

## Where everything lives

| Surface | Route | Who uses it |
| --- | --- | --- |
| **Conflicts hub** | /world/crises?view=conflicts | Everyone. The world map of active wars, with casualties and who holds what. |
| **Conflict record** | \`/world/conflicts/<number>\` | Everyone, at their fog tier. The per-war page: territory, engagements, and (if you have standing) actions. |
| **Combat Command** | \`/world/conflicts/combat\` | Your nation's war room. Order of battle, unit dossiers, forecasts, declaring offensives. |
| **Defence office → Military** | Cabinet office of the defence seat | Recruit units, set postures, upgrade tech, assign units to generals, manage manpower. |
| **Defence office → Commands** | Same office | Build Commands, commission generals, declare war. |
| **Defence office → Doctrine** | Same office | Adopt national doctrine. |
| **Commanding General** | \`/country/<code>/general/commands\` | A CG only. Post your generals to conflicts; name a Theater Commander. |
| **Your profile → Military** | Your character profile | Your own general: rank, XP, trait tree, training. |
| **Executive → Foreign Affairs** | Executive shell | The head of government's war-and-peace surface. |

## Who is allowed to do what

Authority is deliberately split. No single office runs a war.

| Decision | Who may take it |
| --- | --- |
| **Declare war** | Head of government **or** the defence seat holder, then the legislature must ratify it. A country can also be brought in without declaring: a mutual-defence pact (an alliance at the Article 5 posture, or NATO and the Warsaw Pact in Cold War worlds) pulls the other members into a war declared **against** one of them (members not open to players, or allied with the attacker, stay out), and a bloc can vote to enter a war at its own call. See [Declaring War](/wiki/declaring-war). |
| **Recruit, upgrade, set posture, assign units to generals** | The defence seat holder |
| **Commission and dismiss generals** | The defence seat holder |
| **Adopt national doctrine** | The defence seat holder |
| **Post generals to a conflict; name a Theater Commander** | The **Commanding General** of that Command |
| **Declare an offensive at a front** | The **Theater Commander** where one is named; otherwise the defence seat holder |
| **Train a general's traits** | Only that general's own player |
| **Offer or accept peace** | Head of government **or** the **foreign** seat holder |

Two of these are worth reading twice.

**Naming a Theater Commander hands away authority.** The moment a Commanding General designates a TC for a front, the defence secretary can no longer declare offensives there. That is delegation working as intended, not a bug, but it means a defence secretary who names a TC and then wonders why their declare action is blocked has simply given the job away.

**Peace is not the defence seat's call.** War is declared by the head of government or defence minister; peace is negotiated by the head of government or the **foreign** minister. A defence secretary can start a war they cannot end.

## Countries that can actually fight

Not every nation has the machinery.

- **Every sovereign country has a defence seat**, so every control on these pages exists for it: the playable countries and the wider roster alike (US, UK, CN, DE, JP, IE, BR, NG, RU, DD, PL, HU, RO, YU, BG, CS, UKR, BLR, BAL, FR, IT, ES, SE, TR, GR, AT, FI). Whether a *player* can sit in that seat depends on whether the country is open to players in your world; where it is not, the seat is run by the autonomous government, which recruits, deploys and can even ratify its way into a war.
- **Scotland and Wales** each have a defence seat, the Cabinet Secretary for Defence, which works like the Westminster defence secretary.

Era gating narrows this further. West Germany has **no armed forces at all in 1953**: the Bundeswehr stands up in 1955, and East Germany's NVA in 1956. A 1953 world correctly seeds those nations with zero branches rather than inventing a predecessor.

## What you can see: the three fog tiers

A conflict shows you different things depending on who you are. This is enforced on the server: the information you are not entitled to never reaches your browser at all.

![Matrix of what the Public, Command and Archive tiers can see: territory and casualties for all, own order of battle and enemy band from command level, enemy order of battle only in the archive.](/wiki-images/diagrams/conflicts-overview-fog-tiers.svg)

| Tier | Who gets it | What you see |
| --- | --- | --- |
| **Public** | Everyone else | Territory held, cumulative casualties, per-battle verdicts and loss totals. No force composition, either side. |
| **Command** | A belligerent country's posted general, Commanding General, defence seat holder, or head of government | Everything public, **plus** your own live order of battle at that front, plus a coarse read of the enemy ("Stronger force", never a number). |
| **Archive** | Everyone, 480 turns after the war is **resolved** | Everything, both sides, per engagement: who fought, what they lost. The fog lifts entirely for history. |

Note the shape of that: **territory and casualties are public in every tier.** The world always knows how a war is going and how many have died. Only *force composition* is secret, and it stays secret for 480 turns after the war ends, because the day a war ends its order of battle is still a live picture of an army that may fight again. A resolved war reads exactly as it did while it ran until that window lapses; then the record opens for everyone.

Every war that has ended is listed under **Historical Conflicts** at the bottom of the conflicts hub, with its outcome and a link to its record. The card says whether the record is open or when the fog lifts.

One deliberate gap: **incoming offensives are hidden.** You are not told that an enemy has declared an attack on you. You have to infer it from their build-up. Defending well means reading the board, not waiting for an alert.

## The turn rhythm of a war

Wars move on the hourly turn tick, in a fixed order:

1. **Force effects.** Your army's power and readiness feed public safety confidence. Upkeep and readiness drift toward the posture baseline are settled just before, by the defence appropriation sweep.
2. **Battles resolve.** Offensives declared on an *earlier* turn fight now, against the enemy's real units as they stand at this moment.
3. **Generals accrue tenure points**, placed after battles so a general promoted by this turn's fighting is already at the new rank.
4. **Reinforcement.** Manpower regenerates and under-strength units top up in place, still under their own general.

So a turn reads: **fight → count the losses → rebuild.** A formation mauled in step 2 begins recovering in step 4 without leaving the front.

A war also leaves marks outside the war room. Soldiers killed in land battles are **removed from your country's population**, from people aged 18 to 29, so a long war leaves fewer workers, voters and future recruits. Your nation's **approval** answers to how the front is moving, whether treaty allies are pulling their weight, and how long you have been fighting; every plant in a country being fought over loses up to 15% of its output as the front moves across it, until the war ends; every page of a country at war carries a red strip naming the war; and the world's **tension gauge** rises with every war on the board. See [Government Approval](/wiki/government-approval) and [Cold War Tension](/wiki/cold-war-tension).

The one-turn gap between declaring and resolving is the **defender's window**. If your opponent declares on turn 500, it resolves on turn 501, and in between you can reinforce the front, reshuffle generals, or pull out entirely.

## The Cold War layer

Above all the boards on [/world/crises?view=conflicts](/world/crises?view=conflicts) sits the world's shared **tension gauge**: one 0 to 100 reading of how close the standoff is to boiling over, with a feed of the events that moved it and a strip of the world's nuclear powers. Nuclear tests, escalation, and crises push it up; time and detente bring it down, and its band drives readiness, procurement demand, and diplomatic goodwill across every country at once. See [Cold War Tension](/wiki/cold-war-tension) for the gauge itself and [The Nuclear Programme](/wiki/nuclear-programme) for the tree that puts the warheads behind it. Wars between nuclear-armed countries raise tension at once.

The link runs both ways with the crisis system. High escalation in a campaign can open a real shooting war (see [Global Response Crises](/wiki/global-response-crises)), and while shooting wars are active they hold the tension floor up, which is what unlocks wartime crises in [World Events](/wiki/world-events).

Each declared war is also where it starts: a passed declaration, covered in [Declaring War](/wiki/declaring-war), is what creates or joins a conflict, and the front's movement decides when it ends (see [Occupation, Territory & Victory](/wiki/occupation-and-victory)).

## One war, turn by turn

Here is how the pieces meet, with turn numbers. One turn is one real hour.

| Turn | What happens |
| --- | --- |
| 1000 | The defence secretary of country X files a declaration against country Y. It costs 10 action points. |
| 1024 | The 24-turn vote closes. X has a single chamber (a second chamber would vote next), and it returns 61 For and 29 Against, which clears two-thirds of votes cast, so the war opens as conflict #4 and the 10 points come back. Each side automatically commits an opening force worth a fifth of the weaker side's reserve. |
| 1030 | The secretary assigns a division to General Ward. The Commanding General posts Ward to conflict #4, and the division goes with Ward. |
| 1040 | The Theater Commander declares an offensive. |
| 1041 | The battle resolves. The defender had the turn between to reinforce or withdraw. |
| 1200 | The front reaches a pole. The war moves to terms pending and X has 24 turns to name a settlement. |
| 1210 | X names its terms and the war resolves. A 240-turn truce starts for every pair on opposite sides, so no one can re-declare before turn 1450. |
| 1690 | 480 turns after the end, the fog lifts and the full order of battle becomes public. |

## Where you fit

- **Every player:** read the public record, and watch the world gauge. If you sit in a legislature, vote on the declaration and whip for or against it. Your country's approval answers to the war whether or not you hold a military role.
- **Defence seat holder:** recruit, assign, set posture, adopt doctrine, commission generals, and file the declaration. See [Units, Recruitment & Procurement](/wiki/military-units) and [National Doctrine](/wiki/national-doctrine).
- **Commanding General:** post generals and name a Theater Commander. **Theater Commander:** declare offensives. See [Commands & Command Structure](/wiki/military-commands).
- **Head of government or foreign seat holder:** negotiate the way out. See [Peace, Indemnities & Truces](/wiki/peace-and-truces).

**Questions that come up.** *How do I assign stuff to a conflict?* You assign units to a general, and your Commanding General posts that general. *Who declares and who ends it?* The head of government or the defence seat files, and the head of government or the foreign seat negotiates peace. *Why can't I see the enemy's units?* Force composition is hidden behind the fog tiers above. *Can we declare war on non-playable nations?* The target must be open to players in your world, though a country nobody currently plays qualifies. See [Declaring War](/wiki/declaring-war).

**Tip:** the [War College](/wiki/paths/war-college) learning path walks the military pages in order in 93 minutes.

## See also

- New to all of this? [Units, Recruitment & Procurement](/wiki/military-units), then [Generals & the Officer Corps](/wiki/generals).
- Want to start a war? [Declaring War](/wiki/declaring-war).
- Want to win one? [Fighting a Battle](/wiki/fighting-a-battle) and [Occupation, Territory & Victory](/wiki/occupation-and-victory).
- Want to end one? [Peace, Indemnities & Truces](/wiki/peace-and-truces).
- Want to see it all put together? [A War, Start to Finish](/wiki/a-war-start-to-finish).

Live in every world. West Germany has no armed forces in 1953. Last checked 2026-10-29, version 1.18.0. Exact rules: [The Cold War and conflict system (as shipped)](https://docs.lakesidegames.net/design/conflict-system-as-shipped.html)
`;
