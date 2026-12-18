export const congressLeadershipContent = `# Congress Leadership

Winning the Speaker's gavel is worth +3 actions every turn and a 2.0 national influence tier, and the House picks the Speaker by plurality in a single day. Congressional leadership (Speaker, floor leaders, whips) sits at the top of the US legislature, and holding a role also gives you the authority to whip your party's votes. This page covers who can run, who votes, and what happens when a seat goes empty.

Eligible House bills wait for the Speaker of the House to open their floor vote, and eligible Senate bills wait for the Senate Majority Leader. The Speaker or Majority Leader can also decline, which kills the bill. When the office is vacant or held by an NPP, waiting bills open automatically each turn. [Bills & Legislation](/wiki/bills-legislation) explains how to file a bill and how it advances.

## The ballot

Leadership elections are separate from constituency races. They are 24 hour plurality ballots: the candidate with the most votes when the window closes wins, with no majority needed. A tie goes to the candidate who declared first.

1. **A ballot opens** automatically after a House or Senate general election resolves, for each office that is vacant or whose holder's party is no longer the party that should hold it. For minority offices, that comparison uses the leading party of the minority bloc. A minority incumbent can still qualify to run in a reopened ballot. The sitting holder is nominated automatically if they still hold a seat and still qualify. A resolved [general election](/wiki/general-elections) is what opens each new set of ballots.
2. **Members declare candidacy** during the window and members of the chamber vote. Declare from the Congress page, Leadership tab, which shows whether your party qualifies for each office and the voting deadline.
3. **The ballot closes** after 24 hours. The top vote-getter takes the office; the rest are marked failed.

Seated players declare and cast their own ballots. NPPs do not enter these races or vote on their own. A Hard leadership whip can record votes for eligible NPPs.

## Who can run and vote

| Office | Chamber | Who may declare and vote |
| --- | --- | --- |
| **Speaker of the House** | House | Any seated member of any party |
| **President Pro Tempore** | Senate | Members of the Senate's single largest party |
| **Majority Leader** | House and Senate | Members of the chamber's single largest party |
| **Minority Leader** | House and Senate | Members of parties outside the majority bloc |
| **Majority Whip** | House and Senate | Members of the chamber's single largest party |
| **Minority Whip** | House and Senate | Members of parties outside the majority bloc |

The **majority bloc** is the largest coalition or single party in the chamber; the minority bloc is the second largest. Coalition seats (see [Coalitions](/wiki/coalitions)) determine the majority bloc. Seats outside it qualify for minority offices. The majority offices go to the largest single party. Presiding-officer rules in other countries are on [Chamber Leadership](/wiki/chamber-leadership), which runs the same ballot framework.

![Eligibility tree for Speaker, Majority Leader and Minority Leader with a 435 seat example.](/wiki-images/diagrams/congress-leadership-eligibility.svg)

Players from across the House can vote for Speaker. For majority offices, eligible voters come from the largest single party. Minority offices go to those who oppose it. Party-gated offices are also party-gated **tenure**: a sitting Pro Tempore, Majority Leader or Majority Whip who leaves the majority party loses the seat on the spot and a fresh 24 hour election opens. The same goes if your party is simply overtaken as the largest: the check runs when the Congress page is loaded, so the seat is vacated the next time that check runs and a fresh election opens for the new largest party.

Tips: win the Speaker race by being acceptable to both sides, since seated players across parties can vote; to hold a majority office keep your party the largest in the chamber, because losing that status can cost you the seat.

## What the offices pay

| Item | Value |
| --- | --- |
| Ballot length | 24 hours (24 turns), plurality, ties go to the earlier declaration |
| Motion to vacate the Speaker | Needs For votes from an absolute majority of all House seats: 218 of 435 |
| Extra actions per turn | Speaker +3; Majority and Minority Leaders +2; Pro Tempore +1; Whips +1 |
| National influence tier | Speaker, Majority Leader, Pro Tempore 2.0; Minority Leader 1.5; Whips none |

You get the highest single leadership action bonus you qualify for, not the sum. Influence tiers also do not stack with your other offices: you get your highest one (see [Elections Player Guide](/wiki/elections-player-guide)).

Whips can be issued by party chairs, vice chairs and chamber leaders; see [Voting & Whips](/wiki/voting-and-whips), where the leaders you elect here gain the authority to whip their party's members and NPPs. Senate floor leaders also organise the count and the abstention strategy on a [filibuster](/wiki/cloture-and-filibuster), and the Senate holds the [confirmation votes](/wiki/confirmation-process).

## A 435 seat House

Party A holds 230 seats, Party B holds 205. A is the single largest party, so A is the majority.

- **Speaker:** every seated member of A and B can run and vote.
- **Majority Leader:** only A's members can run and vote. B's members cannot.
- **Minority Leader:** only members of parties outside the majority bloc, here B, can run and vote.
- A Speaker who wins gets +3 actions per turn and a 2.0 influence tier. If B's members file a motion to vacate, 218 For votes are needed. B's 205 seats are not enough on their own, so they need 13 members from A or from NPP blocs that vote to remove the Speaker.

## Removing a Speaker

Any House member can file a motion to vacate, and any House member can vote For or Against. If it passes, the Speaker is removed immediately and a fresh Speaker election opens. If it fails, the Speaker stays. NPP blocs are given a vote when the window closes, and a seat that does not vote counts the same as a vote to keep the Speaker.

## Expelling a US senator

Open **Congress**, switch to **Senate**, and look for **Senate expulsion motions** in the leadership view. A sitting player senator can select a single seated senator and give a reason. The target may be a player or an NPP. Each seat can have one motion open at a time. A multi-seat NPP bloc cannot be targeted as one senator.

Senators have 24 turns to vote. The motion needs ayes from at least two-thirds of the currently occupied Senate seats, rounded up. With 90 occupied seats it takes 60 ayes, even if fewer senators vote. Abstentions do not help the motion, and NPP senators cast their votes at resolution.

If it passes, the seat becomes vacant. The state governor can appoint a replacement for the remainder of the term. The motion applies to the selected senator's term, so a replacement who takes office while the vote is open cannot be removed by that motion. Executive removal follows the separate [Impeachment](/wiki/impeachment) process.

## When a chamber flips

When the largest party changes, the majority offices (Majority Leader, Majority Whip and, in the Senate, Pro Tempore) reopen for the new largest party. After every House or Senate election, each office is checked the same way: majority offices against the largest party, minority offices against the largest party in the minority bloc, and the Speaker against the largest party. A vacant office or a difference in the compared party can reopen the ballot. Senate election classes make no difference.

Live in the United States in every era. Other countries use the shared presiding-officer ballot described on [Chamber Leadership](/wiki/chamber-leadership); the UK, Japan and Germany add their own parliamentary offices on their country pages ([United Kingdom](/wiki/uk-overview), [Japan](/wiki/jp-overview)). Whips are elected on the same 24 hour ballots as the leaders.

Last checked 2026-10-29, version 1.18.0. Exact rules: [Congress leadership design doc](https://docs.lakesidegames.net/design/congress-leadership.html)
`;
