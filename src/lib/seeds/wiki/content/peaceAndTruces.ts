export const peaceAndTrucesContent = `# Peace, indemnities & truces

Most wars do not end by conquest. Twenty unanswered decisive wins is a very long campaign, and the side that is losing usually has a cheaper option: **buy its way out**.

Peace in A House Divided is a bilateral deal between **two countries**, not between two sides. You are ending *your own participation* in a war. Everybody else keeps fighting.

## A peace offer in short

One country offers another a settlement for one war. The other can accept, reject, or let the 72-turn window lapse. If accepted, one term applies, the leaver stands down, and a 240-turn truce starts between the two. The war carries on for everyone else.

![Lifecycle of a peace offer from choosing terms through a 72 turn window, accept, reject or withdraw, revalidation and applying payment, stand down, roster removal and a 240 turn truce.](/wiki-images/diagrams/peace-and-truces-offer-lifecycle.svg)

### The numbers

| What | Value |
| --- | --- |
| Offer window | 72 turns (three real days) |
| Terms per settlement | Exactly 1 |
| Indemnity ceiling | 2 times the payer's annual GDP |
| Demilitarisation length | 240 turns by default, 1 to 480 |
| Truce after any war | 240 turns, every pair on opposite sides |
| Victor's window to name terms | 24 turns |
| Who can answer an offer | Only the country it was made to |
| Who can withdraw an offer | Only the country that made it |

### Country X buys its way out

Country X has a GDP of 3,000,000 in its own currency units, so its indemnity ceiling is 6,000,000. It is losing a war to Y and offers a payment of 150,000, which is 5% of its yearly GDP and well under the ceiling. Y accepts on turn 1030, inside the 72 turns. 150,000 leaves X's treasury and is credited to Y, converted from X's currency. X's generals are un-posted and its units go back to reserve. X comes off its side's roster. A truce runs from turn 1030 to turn 1270 between X and Y. If X was the only country on its side, the war ends and Y is recorded as the winner.

## Who negotiates

Peace is **not** the defence seat's job.

| Power | Who holds it |
| --- | --- |
| Declare war | Head of government **or** defence seat holder |
| Negotiate peace | Head of government **or** **foreign** seat holder |

Two offices, no precedence between them: either may act. This is a deliberate constitutional split: **the minister who takes you into a war is not the minister who takes you out of it.**

**Where to click:**

| If you are… | Go to |
| --- | --- |
| Head of government | Executive shell → **Foreign Affairs** tab |
| Foreign minister | Your cabinet office → **Overview** tab |

## What an offer contains

| Field | |
| --- | --- |
| **The war** | Which conflict you are leaving. |
| **The other party** | A single country on the opposing side. |
| **Who leaves** | Yourself, or them. An offer can propose your own withdrawal, or ask theirs. |
| **The term** | What the settlement changes. Available terms depend on the conflict. |
| **Justification** | An optional public note, moderated. Published on the conflict record once accepted. |

## Peace terms

A settlement carries **exactly one** term. Not two, not none: you choose what this war was for. A white peace is a term in its own right, the one that takes nothing.

| Term | What it does |
| --- | --- |
| **White peace** | The war ends where it began. No victor is recorded and nothing changes hands. |
| **Indemnity** | The payer hands over money, in their own currency. |
| **Regime change** | The other country changes its system of government. Its legislature is dissolved and fresh elections are called. |
| **Demilitarisation** | The other country may award no new defence contracts for a set number of turns. |
| **Region cession** | One lead country transfers a bordering region to the other and withdraws from the war. |

### The white peace

Status quo ante. Neither side is recorded as having won, no money moves, no government falls, and no army is barred from re-arming. Everybody goes home and the truce runs.

An economy-only government accepts a valid white-peace offer automatically. Concessions from an economy-only government are handled in the victory terms window after a decisive victory.

**It is not the same as an indemnity of zero.** That is a settlement one side imposed and chose to take nothing from, and the war record still names a winner. A white peace names none. If you are choosing between them, ask whether you want the history to say you won.

**It is available even to a side that has won outright.** Running your front to the end of the track and then signing a white peace is a real choice: you take nothing and the record shows nothing was settled.

**Where a war was being fought over a question, a white peace hands the question back.** The German Question is the case that exists today: a war fought over Germany that ends in a white peace does not decide it. The crisis comes off ice and resumes on the diplomatic track exactly where it stopped, with the same index, the same institutions and the same ladder position it had when the shooting started. Win that war and you take the settlement outright; draw it and you are back to arguing.

### The indemnity

**Either party may be the payer.** This is not a formality: both directions are real plays:

- **The losing side pays to get out.** The obvious case: buy your way out of a war you are losing.
- **The winning side pays to disengage.** Less obvious and just as legitimate. If you are winning a war you no longer want (because the real threat is elsewhere, or the grind is costing more than it is worth) you can pay your opponent to let you leave.

**An indemnity of zero is not a white peace.** No money moves either way, but an indemnity is a settlement one side imposed, and the record names a winner. If you want the history to say nobody won, choose the white peace.

**Amounts are always quoted in the payer's local currency**, and converted on the way to the recipient. Every treasury is denominated locally, so moving the raw number would invent or destroy value at the exchange rate.

**There is no affordability check.** A payment can push the payer into the red, which is what national debt is. Requiring a surplus would mean a country already in debt could never buy peace, which is most of the countries that would want to.

**An indemnity is capped at twice the payer's annual GDP.** A reparation can be ruinous; it cannot be arbitrary.

### Regime change

The country changes its system of government. A one-party state becomes a democracy, or a democracy becomes a one-party state (see [One-Party States](/wiki/one-party-states)): the conversion runs both ways.

**Its legislature is dissolved and fresh elections are called.** The sitting government falls with it. There is a short interregnum before the campaign opens, so the fall is visible rather than instant.

A settlement can never install a monarchy: there is no dynasty for a treaty to seat.

**The rest of the calendar is left alone.** The dissolution brings one election forward. Every later election stays on the date it already had, and where that date now falls too close to run a nomination period, that election waits for the following cycle instead.

### Demilitarisation

The country may award no new defence contracts (see [Defence Procurement](/wiki/defence-procurement)), and no company may accept a new order from it, for a set number of turns. The default is **240 turns**, the same length as the truce, so the bar on re-arming and the bar on re-declaring lapse together; the offerer may set anything from one turn up to **480**.

**What it has already bought still arrives.** Live contracts keep delivering and orders already placed can still be wound down. This is a bar on re-arming, not a teardown: the army decays through ordinary upkeep while nothing new comes in to replace it.

**The bar is visible to the country under it**, with the turn it lapses named, rather than being discovered by a refusal.

### Region cession

The two countries leading an ongoing war can negotiate the transfer of **one region**. The receiving country must reach the usual threshold for demanding an end to the war. Choose a region that shares a land border with territory the recipient already owns. A country cannot give up its capital region or its last region.

The ceding country withdraws when the offer is accepted. The transferred region joins the receiving country with full regional representation. Both countries must agree, and the game checks the war position, ownership and border again when the offer is accepted.

## Asking the other side to leave

An offer does not have to be about your own withdrawal. You can ask a country on the other side to leave the war while **you stay in it**.

**They still have to agree.** No government is ever removed from a war without its own consent. What changes is what you may put on the table: normally you would pay them to go.

**This is how a coalition comes apart.** You do not have to beat an alliance. You have to make its cheapest member leave, and now you can ask.

**A country dragged in by a treaty may also buy its own way out.** Mutual defence pulls an ally into the war, but it no longer holds them there until the member they came to defend settles. They can negotiate their own exit, at whatever price the other side will take.

### The one thing you cannot simply buy

**A withdrawal that would end the war outright needs the ground to justify it.** If the country you are asking to leave is the last one on its side, or takes its treaty allies with it, then its departure hands you the war. You may only demand that once the front has moved well into their territory, at the point the war is already visibly winding down in your favour.

Short of that, you are not negotiating a settlement, you are buying a victory, and the answer is no.

**A white peace is always allowed, whatever the ground looks like.** It records no winner and moves nothing, so there is nothing to buy. A war fought over an open question ends with the question still open.

## The rules an offer must clear

1. **The war must not already be over.**
2. **Neither side may be a generated force.** You cannot negotiate with an insurgency: there is no government on the other end to address an offer to. The panel says exactly that rather than a confusing "must be a belligerent" message.
3. **Both countries must be belligerents in that war**, by explicit roster membership. Bloc affinity is not enough: a country pulled toward a side by its alliance has not declared war on anyone, and cannot be offered a settlement for a war it never joined.
4. **You must be on opposite sides.** You cannot make peace with an ally.
5. **The term must be valid.** A white peace carries no fields and is always valid. An indemnity must not be negative, must not exceed twice the payer's annual GDP, and its payer must be one of the two parties. A regime change must name a system the country does not already have, and cannot install a monarchy. A demilitarisation must last at least one whole turn.
6. **A withdrawal you are asking of them must not end the war**, unless the front has moved well into their ground, or the term is a white peace.
7. **The war must not already have been won outright.** Once a front reaches the end of the track there is nothing left to negotiate: the victor is choosing what to take.

## The 72-turn window

An offer stands for **72 turns** (three real days) then lapses.

The duration is fixed and not negotiable. One less thing to argue about, and a window nobody chooses cannot be chosen badly.

Expiry is **lazy**: an offer that has passed its window is dead whether or not anything has got round to marking it so. It cannot be accepted, rejected or withdrawn after the fact.

## Answering an offer

Three responses, and **who may take them is strictly assigned**:

| Action | Who |
| --- | --- |
| **Accept** | Only the country the offer was made *to* |
| **Reject** | Only the country the offer was made *to* |
| **Withdraw** | Only the country that *made* it |

You cannot accept your own offer.

Everything is **revalidated at acceptance**, not just when the offer was made. An offer sits for up to three real days while the world moves: the war may have ended, or either party may have already left it. A stale deal is refused rather than moving money over a war nobody is fighting.

## What acceptance does

In order:

1. **The offer is claimed.** This is what makes a double-accept impossible: two simultaneous requests can both pass validation, but only one can move the offer off "pending," and the loser applies nothing.
2. **The agreed term takes effect.** An indemnity is paid in the agreed currencies, and a regional cession transfers the named region.
3. **The leaver stands down.** Their general postings at that conflict are dropped, and every unit that was there returns to reserve.
4. **The leaver comes off their side's roster.** The war continues for everyone else.
5. **A 240-turn truce is recorded** between the two parties.
6. **If the leaver was the last country on their side, the war ends outright**: the other side wins, and every remaining cross-side pair is truced too.

The settlement changes rosters and can end the conflict (see [Conflicts & the Military System](/wiki/conflicts-overview)), and ending a war stops its effects on approval, though exhaustion heals slowly (see [Government Approval](/wiki/government-approval)).

That last point is how most negotiated wars actually finish. A two-country war has one country per side, so **the first accepted peace offer ends it**.

## Winning outright: dictating terms

If your front runs all the way to the end of the track, the war is won, but it does not end on the spot. The fighting stops, every unit goes back to reserve, and you have **24 turns** to name one available dictated term. Nobody has to agree. Regional cession requires an accepted offer during the war. If the window lapses, the war ends with a zero indemnity recorded as a dictated settlement, and the victor is still recorded as the winner. The full sequence is on [Occupation, Territory & Victory](/wiki/occupation-and-victory).

Only the country that started the war on the winning side names the terms, and they land on the country that started it on the losing side. Allies who joined later get the truce and nothing else. A banner on your country's pages counts down the window, and you act from the war's own record page under **World, Conflicts**. A war against an insurgency, or one whose losing founder already left on a separate peace, skips this window and ends at once.

## Why it is country-by-country

Whole-side peace fails because one inactive country on a roster could never consent, and would freeze the war for everybody. Bilateral peace also follows the consent rule used across the system: no player commits another player's army. Your ally can leave a war without your permission, and you can stay in one they have abandoned. A coalition can be dismantled one member at a time.

## The 240-turn truce

Every war ending, negotiated, conceded or won outright, records a 240-turn truce between the parties. Neither may declare war on the other until it lapses. It is not a negotiated term and cannot be traded away. It stops a beaten country being re-declared on the moment the attacker's 120-turn cooldown lapses, so it outlasts the cooldown by 120 turns on purpose. Truces cover every pair on opposite sides, not only the principals. Same-side pairs are never truced. The truce bars either country from re-declaring; the full rules are on [Declaring War](/wiki/declaring-war), where your declaration is what you are now unwinding.

## Timing: when to sue for peace

**Watch the war's status.** A conflict flips to **Winding Down** when the front has travelled about three-quarters of the way from where it started. If that is against you, your offer is about to get much more expensive. If it is in your favour, you can demand more.

**Offer early in a losing war.** Territorial position is public, and once you are visibly winding down your leverage is gone.

**Use white peace liberally.** It ends a stalemate and buys a 240-turn truce at no cost.

**Buy out the coalition's weakest link,** or pay to leave a war you have stopped wanting.

**Do not expect to negotiate with an insurgency.** Generated forces have no government to address.

**Make sure a foreign minister exists.** A country with no head of government and no foreign seat holder cannot negotiate peace at all.

## Who does what

- **Head of government or foreign seat holder:** make, answer and withdraw offers. Executive shell, **Foreign Affairs** tab, or the foreign office **Overview** tab.
- **Victor:** name a term within 24 turns.

**Questions that come up.** *Who makes peace, the defence minister or the foreign minister?* The foreign minister or the head of government. *I made an offer by mistake, how do I withdraw it?* The country that made it can withdraw it while it is pending. *Why can I not declare on them again?* The truce. *Can I make peace with only one enemy of the alliance?* Yes, every offer is between two countries, and the war goes on for the rest.

## See also

- [A War, Start to Finish](/wiki/a-war-start-to-finish): a negotiated ending in context.

Works in every world and era. You cannot negotiate with an insurgency or other generated force. Last checked 2026-10-29, version 1.18.0. Exact rules: [The Cold War and conflict system (as shipped)](https://docs.lakesidegames.net/design/conflict-system-as-shipped.html), under Ending a war
`;
