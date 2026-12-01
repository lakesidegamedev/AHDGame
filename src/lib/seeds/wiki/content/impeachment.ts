export const impeachmentContent = `# Impeachment

With all seats filled, removing a US President takes 218 of 435 House seats and then 67 of 100 Senate seats. The game calculates those thresholds from the seated members at the end of each vote. Seated members who abstain or stay silent still count toward the threshold. National impeachment in presidential systems uses two chambers, while a governor's case goes to the state legislature. Parliamentary countries use a [Vote of No Confidence](/wiki/no-confidence-votes).

## Removing a President

1. **Filing.** A sitting member of the lower chamber (the US House) files articles. Only one case per target can be active at a time.
2. **Lower chamber vote, 24 turns.** Needs a strict majority of **seated members**. In a full US House, 218 ayes are required. Seated members who abstain or stay silent still count toward the threshold.
3. **Upper chamber vote, 24 turns.** Needs **two-thirds of seated members**, rounded up. In a full US Senate, 67 ayes are required. With 90 seated senators, the threshold is 60.
4. **Conviction.** The President is removed and the seat is vacated. In the US the Vice President takes over that turn (unless the Vice President has already reached the presidential term limit). The sitting cabinet stays in place; it is only cleared when a President is next seated by election (see [Cabinet](/wiki/cabinet)). If the lower chamber does not impeach, the case ends there.

NPP blocs vote too. The target's own party defends them, opposition blocs from another major party vote to remove unless they sit close to the target ideologically (then it is a coin flip between removing and abstaining), and other blocs only back removal, half the time, when they are ideologically far from the target. A bloc with no usable signal abstains, which counts against passage. Whips decide how NPP blocs and party members vote on each stage (see [Voting & Whips](/wiki/voting-and-whips)).

## Removing a US Vice President or cabinet member

The United States uses the same House and Senate votes for its Vice President and for eligible cabinet members. Open the US [Legislature](/country/us/legislature) and select the official in the impeachment panel. A cabinet case is tied to the appointment. It can target a non-acting player appointee or a Senate-confirmed NPP. Acting secretaries are outside this process.

Conviction of the Vice President vacates the vice presidency. Conviction of a cabinet member vacates that appointment. An elected seat the same character holds is unaffected.

## Removing a governor

The case starts at the conviction stage. A sitting member of that state's legislature files, and the legislature needs two-thirds of its seated members within 24 turns.

![Impeachment paths: lower chamber then upper chamber vote for a President, and a single two-thirds vote for a governor.](/wiki-images/diagrams/impeachment-process.svg)

| Item | Value |
| --- | --- |
| Lower chamber vote | 24 turns, strict majority of seated members |
| Upper chamber vote | 24 turns, two-thirds of seated members, rounded up |
| Governor vote | 24 turns, two-thirds of seated state legislators |
| Post-election filing wait | 72 turns after a recorded President or governor election |
| Re-filing cooldown | 48 turns (1 game year, 2 real days) against the same target |
| Active cases per target | 1 |

There is no action point or influence cost to file.

## When the numbers fall short

A full US House has 435 seated members and needs 218 for articles. A party holds 230 seats but only 200 of them vote. The articles fail, even with no Nay votes, because 200 is under 218. The next filing against the same President has to wait 48 turns. In a full Senate of 100 seats, conviction needs 67. If 60 vote to convict and 40 vote against, the President stays, even though 60 percent voted yes.

Removing a President is meant to be hard to do by accident or on a thin turnout. Counting every seated member means the opposition has to turn up and vote aye, and staying away helps the target.

## Where you fit in

- **File articles** if you hold a lower-chamber seat for a national case or a state legislature seat for a governor case.
- **Vote** in the lower or upper chamber while a case is open.
- **Whip** your party's NPP blocs on the case before the window closes.
- **If you are the target:** keep your party's blocs loyal. They defend you, and every seat that does not vote helps you.

- **How do I impeach the President?** Hold a lower-chamber seat, file articles, then get a strict majority of seated House members followed by two-thirds of seated senators, each within 24 turns.
- **What happens if the US President is removed?** The vice presidency is next in the succession order.
- **How many votes do I need?** Strictly more than half of seated members for the lower chamber and two-thirds of seated members for the upper chamber or a governor.

The President can also dismiss a cabinet member directly. See [Cabinet](/wiki/cabinet).

Live in presidential countries such as the US. Parliamentary countries use no-confidence votes instead. Governor impeachment applies to presidential countries with state-level legislatures and governors.

Technical references: [US cabinet removal](https://docs.lakesidegames.net/design/cabinet.html#removal-by-impeachment) and [parliamentary government](https://docs.lakesidegames.net/design/parliamentary-government.html).
`;
