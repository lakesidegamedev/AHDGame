export const occupationVictoryContent = `# Occupation, territory & victory

You can win every battle and still not win the war. A war is won by **taking ground and holding it**, one engagement at a time, over dozens of turns, and the ground is a single number that moves a little after each fight (see [Fighting a Battle](/wiki/fighting-a-battle)).

This page covers that number: why it starts where it does, what it does to your supply, and what happens when it reaches the end.

## One meter, 0 to 100

Every war has one territory meter, running 0 to 100, that measures how much of the host country side B holds. A war opens at the host's own end of the meter. Each battle with a winner pushes the meter towards the winner's end. The farther the front moves from where it started, the worse its supply gets, so a deep push gets harder to sustain. If the meter sits at an end for long enough, the war goes to terms. This page covers that arc.

### The numbers

| What | Value |
| --- | --- |
| Meter range | 0 to 100 (side B's share of the host) |
| Opening position | The host's own end (0 or 100), or 50 for a proxy war |
| Decisive wins needed for a full sweep | About twenty, none answered |
| Winding Down starts | Three-quarters of the way from the starting line to an end |
| Minimum war age before a pole can win it | 24 turns |
| Victor's window to name terms | 24 turns |
| Truce after the war | 240 turns, every pair on opposite sides |
| Fog on forces after the war | Lifts after 480 turns |
| Supply floor | Never zero |
| Home-soil supply bonus | 25% more hauled for the side fighting on its own soil |

### Eight decisive wins in

Side A (the attacker) declares on country C, hosted on side B. The meter opens at 100 because C holds all of its own soil. Each decisive A win takes about one twentieth of the track, so after 8 decisive wins and no reversals the meter reads about 60. A narrow win takes a smaller slice, and a B victory on the next turn puts back a slice of the same size. At about 25 the front has travelled three-quarters of the way and the status changes to Winding Down. If the meter reaches 0 and the war is at least 24 turns old, it goes to terms pending. The 24-turn minimum is rarely the limit, because the grind takes many times that.

## Reading the control number

Every conflict has exactly one territorial number: **control**, running 0 to 100.

It measures **the share of the host country's territory held by side B.**

- **0**: side A holds all of it.
- **100**: side B holds all of it.

That single scalar is the entire territorial state of the war. There is no per-province ledger, no list of captured cities. The map shading is *derived* from this number.

Both sides always see it. **Territory is public in every fog tier**: the world knows how a war is going, even if force compositions are secret.

## Where a war starts

Getting this wrong means reading the meter backwards. The host country and starting pole are set when the war opens (see [Declaring War](/wiki/declaring-war)).

**A conflict opens at the host's own pole.**

| Situation | Opening control |
| --- | --- |
| The host is on side A | **0**, they hold all their own soil |
| The host is on side B | **100**, same, from the other end |
| The host is on neither side (a proxy war) | **50**, genuinely contested ground |

So **an interstate invasion opens with the defender holding 100% of their own territory**, which is exactly right: you have not invaded yet. If you declare war on China, the war is hosted in China, and China starts holding all of China.

A conflict also records the **starting line** it opened at. Almost everything below is measured from *that* point, not from the middle of the track.

**A new war starts slowly.** The two sides do not field their armies at the same pace, since a defensive pact answers at once but a coalition of attackers needs bills and mobilisation. So the front moves at a fraction of its normal pace on the first turn of a war and speeds up to full pace over the opening 50 turns. A pole win cannot take effect before the war is 24 turns old, which gives the other side time to field an army.

## Moving the line

Every battle that produces a winner and is placed on a front moves control toward the winner's pole.

How far depends on how decisively it was won:

- **A decisive victory takes the full step.**
- **Narrower wins scale down** in proportion to the margin. A pyrrhic victory barely moves the line at all.
- **A loser who broke off in order yields less ground** than one broken in place: an orderly retreat is genuinely better than a collapse.
- **Partisan resistance slows occupiers.** In an interstate war, resistance grows as the occupier controls more of the host country. It cuts the occupier's territorial gains by 5% at half occupation and up to 20% at full occupation. The conflict record shows the current reduction. The defending country's advances use the ordinary step.
- **Defensive wins push the line back** by exactly the same rule. There is nothing special about attacking; a successful defence is territorial progress.

The territorial result and the verdict come from the same number, so they can never disagree: a Decisive Victory always moves more ground than a Pyrrhic one.

### How long is a war?

A full campaign needs roughly **twenty or more decisive wins that go unanswered**. Narrow wins, orderly retreats, and partisan resistance take smaller slices. Every defensive win pushes the line back, so a contested war takes longer.

Combined with attrition, that means wars are not decided in an afternoon. You will win a battle, take a slice, discover half your divisions are at 60% strength, and have to pause and rebuild before you can push again. **The grind is the design**: see [Manpower & Conscription](/wiki/manpower-conscription) for why the pauses happen.

## Supply follows the front

Supply is not a fixed property of a side. It is **derived from how far the front has moved from its starting line**, and it is recomputed after every engagement.

- **Push forward and your supply degrades.** You are overextending: longer lines, hostile ground, a theatre you do not control.
- **Get pushed back and your supply degrades much faster.** Compression into a pocket hurts considerably more than overextension does.
- **A front that swings back recovers its supply.** This is derived, not accumulated: retake ground and your logistics improve again. Nothing is permanently lost.
- **Supply never falls to zero.** There is a floor.

Because everything is measured from the starting line, **both sides sit at their neutral baseline at kickoff**, whatever that starting line happened to be. An invader does not begin the war at minimum supply merely because they hold 0% of the defender's soil.

The war room shows your supply as **SUPPLIED · STRAINED · SHORTAGE · CUT OFF**. It is not decoration: degraded supply materially weakens your side in battle. A front that reads SHORTAGE is telling you that pushing further will make things worse, and that consolidating might be the better move.

Displacement is one input to that readout, not the whole of it. The readout is what the front can haul against what you have posted there, so a huge force at one front reads short even at the starting line. **The side fighting on its own soil hauls 25 percent more**: the nation that was declared on, and its allies at that front, have depots, rail and interior lines behind them. An invader has to bring all of that with it.

How the front is moving also affects approval at home; see [Government Approval](/wiki/government-approval). This produces the natural rhythm of a real campaign: **advance, overextend, stall, consolidate, advance again.**

## Winding Down

When the front has travelled roughly three-quarters of the way from its starting line toward a pole, the conflict's status changes from **Active** to **Winding Down**.

It is a public signal that a war is approaching its conclusion, visible to everyone (status follows from the meter, while fog tiers and the historical record follow from when the war resolves; see [Conflicts & the Military System](/wiki/conflicts-overview)), including neutrals deciding whether to intervene and to the losing side deciding whether to sue for peace.

**It can reverse.** A front that swings back out of the enemy heartland returns to Active. Winding Down is a description of the current position, not a countdown.

## The front map

The conflict record and the war room both render a **front map**: the host country's real regions, shaded by who holds what.

The shading is derived from the control number: enough regions are shaded by area to cover the occupied percentage, ordered **nearest the invader first**. Where there is no geographic anchor, shading works from the periphery inward, so **the capital falls last**.

Countries with no mapped region data fall back to the meter alone.

## Victory

**Control reaching 0 or 100 can win the war once it has lasted 24 turns.** A side
that reaches a pole earlier must keep it until that minimum passes. If the enemy
pushes the line off the pole first, the war continues.

The defender's opening ownership is not a victory waiting to happen. An interstate
war begins at the defender's pole, but that position carries no victory stamp until
the front first moves away and a battle later returns it there. A war in which nobody
ever crosses the border therefore does not resolve automatically on turn 24.

Once the minimum has elapsed and a side holds a pole:

1. The fighting stops. The conflict moves to **terms pending**: it takes no more offensives, accepts no more peace offers and admits no new belligerents, but it still counts as a live war everywhere else, so the wartime strip stays up and no second war can be declared between the same countries.
2. **Every belligerent stands down.** For each country, its general postings at that conflict are dropped, which returns all of their units to reserve.
3. **The victor has 24 turns to name a settlement.** The country that began the war on the winning side chooses one term (a white peace, an indemnity, a change of government, a bar on re-arming, or, where the German Question rides on the war, reunification), and it lands on the country that began it on the losing side. Nobody has to agree. Let the window lapse and the war ends with nothing taken. See [Peace, Indemnities & Truces](/wiki/peace-and-truces).
4. When the term is applied or the window lapses, the conflict is marked **resolved**, the winner and end turn are recorded, and **truces are recorded between every cross-side pair**: 240 turns, about ten real days.
5. **The fog stays down for 480 turns, then lifts entirely.** Until then the conflict page reads as it did during the war: territory, casualties and verdicts for everyone, your own side's rosters for a belligerent's seats. Once the window lapses the page becomes an open archive: both sides' rosters, every engagement, what each formation lost. The war is listed under Historical Conflicts on the conflicts hub from the turn it ends.

![Timeline from a front reaching a pole through a 24 turn minimum, terms pending, resolution, a 240 turn truce and the fog lifting 480 turns after resolution.](/wiki-images/diagrams/occupation-and-victory-timeline.svg)

Two exceptions skip the terms window once the pole becomes eligible and resolve outright: a war against an **insurgency** (no government to impose on), and a war whose losing **founder already left** on a separate peace (nobody is left holding the claim).

Standing down works by removing the **posting**, not by clearing unit locations. Since a unit's position is a cache of its general's posting, clearing the location alone would simply be re-derived back to a dead front on the next reconcile. Removing the posting is what actually brings the army home.

### The war goal is not enforced at victory

The war goal recorded at declaration is only a record of what the war was declared for. Reaching a pole decides the war on territorial grounds regardless of what was declared; the victor may name any allowed term, and the goal is not consulted.

Occupation measures wartime control. To transfer a region permanently, the countries leading the war must agree on a [region cession](/wiki/peace-and-truces#region-cession) while the war is still active.

## Wars that end without a pole

Territory is not the only exit. A war also ends when **one side's roster empties**: every country on it has made a separate peace and left. The last country to leave hands victory to the other side.

That is often the realistic outcome. Twenty unanswered decisive wins is a very long campaign; buying your way out is frequently cheaper than fighting to a pole. See [Peace, Indemnities & Truces](/wiki/peace-and-truces).

## Playing the meter

**Read the meter from the right end.** Control is *side B's* share. If you are side A, your progress is the number going **down**.

**Do not read a fresh invasion as "losing."** Opening at the defender's pole is the starting line, not a deficit.

**Expect to pause.** Attrition will force it. Plan reinforcement capacity (reserve law, manpower pool, replacement mode) before the campaign, not during it.

**Consolidate when supply degrades.** Pushing through SHORTAGE compounds the problem. Holding lets the front stabilise and your units rebuild.

**Defending is progress.** Every defensive win pushes the line back by the same rule an attack would. A war can be won without ever declaring an offensive.

**Being pushed back is worse than overextending.** Compression hurts supply far more. Do not let a front collapse when an orderly withdrawal is available: a loser who breaks off in order also yields less ground.

**Winding Down is a negotiating signal.** When your enemy's war goes visibly into its last quarter, that is the moment their peace offer gets cheap, or yours gets expensive.

**Never leave a front undefended.** An unopposed offensive advances at full rate. Refusing to fight does not stop the map from moving.

## Who does what

- **Fight and hold ground** by winning battles; see [Fighting a Battle](/wiki/fighting-a-battle).
- **Read the meter** on the conflict record and the war room. If you are side A, your progress is the number going down.
- **Name or accept terms** once the war is decided; see [Peace, Indemnities & Truces](/wiki/peace-and-truces).

**Questions that come up.** *Which way does the meter go if I am side A?* Down. *Why did the war not end when I reached 100%?* The pole must be reached by the front moving there, the war must be at least 24 turns old, and a defender who simply starts at their own pole has not won anything. *Did I win if I take everything?* Yes, at a pole, and then the victor names a settlement. *How can a region change countries?* The countries leading an ongoing war can agree on one bordering region as a [peace term](/wiki/peace-and-truces#region-cession).

## See also

- [A War, Start to Finish](/wiki/a-war-start-to-finish): the whole arc.

Which side a country on neither roster joins depends on the era's live bloc roll, and proxy wars resolve through their own pole hold. A war against an insurgency, or one whose losing founder has already left on a separate peace, skips the terms window; wars hosted in a country on neither side open at 50. Last checked 2026-10-29, version 1.18.0. Exact rules: [The Cold War and conflict system (as shipped)](https://docs.lakesidegames.net/design/conflict-system-as-shipped.html), under Battles and territory. Step sizes and supply constants are intentionally not published in the wiki.
`;
