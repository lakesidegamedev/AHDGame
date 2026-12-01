export const referenceOfficesContent = `# Reference: Offices

Before you chase a seat, check what it pays in actions and how long it lasts. This page lists the offices of the four longest-established playable countries (US, UK, DE, JP): how each is won, its term length, its action bonus, and what it does for your character. Central bank chair roles are included: they are not elected through standard elections. For Ireland, Brazil, Nigeria, China, the Soviet Union and East Germany, the office tables live on each country hub (see [Getting Started](/wiki/getting-started)); the [Cabinet Guide](/wiki/cabinet-guide) reads every country's cabinet seats live from configuration.

---

## United States

The US uses a **presidential system** with directly elected executives. The legislature is bicameral: Senate (upper) and House (lower). Sub-national offices include Governor and State Senator.

### President

| Field | Value |
|---|---|
| Won by | National general election (a majority of the Electoral College the era apportions: 270 of 538 modern, 266 of 531 in the 1950s) |
| Term | 4 years (192 turns) |
| Action bonus | +4/turn |
| Party strength weight | 1.0 |

The President is the most powerful office in the game. Winning requires a national campaign, strong NPI, and party organization in swing states. Cabinet nominations are made by the President and confirmed by the Senate (with one acting appointment per seat per term to bridge a vacancy). The President can veto federal legislation. National approval is computed from the country's condition rather than the President's own favorability, but the President answers for it at the polls.

**Running mate:** A presidential candidate can invite an eligible player from the same country. That player joins the ticket only after accepting the invitation. If a player nominee reaches the general with neither a running mate nor a pending invitation, the game may invite a same-party player, starting with the highest-favorability candidates. It may find nobody to invite, and the nominee can invite someone else. The candidate, sitting President and active unsuspended candidates in the same race are ineligible; a suspended candidate may be invited. Presidential term limits can also bar a player.

### Vice President

| Field | Value |
|---|---|
| Won by | Chosen by the presidential candidate as running mate and elected with the ticket |
| Term | 4 years (with President) |
| Action bonus | +2/turn |
| Party strength weight | 1.0 |

The VP succeeds the President if the seat becomes vacant.

### US Senator

| Field | Value |
|---|---|
| Won by | State general election (FPTP, single-seat) |
| Term | 6 years (288 turns) |
| Action bonus | +2/turn |
| Party strength weight | 0.8 |
| Chamber | U.S. Senate (100 seats) |

Senate seats are staggered across 3 classes, so only one class is up in any given election cycle. Senators serve 6-year terms; confirming Cabinet and judicial nominees requires a Senate majority. Leadership positions (Majority Leader, Minority Leader, Whip) are available to Senators and add actions on top of the seat: +2 for the Majority or Minority Leader, +1 for a Whip or the President pro tempore. See [Chamber Leadership](/wiki/chamber-leadership).

### US Representative (House)

| Field | Value |
|---|---|
| Won by | State general election (FPTP or proportional by state) |
| Term | 2 years (96 turns) |
| Action bonus | +1/turn |
| Party strength weight | 0.9 |
| Chamber | U.S. House of Representatives (435 seats) |

The shortest term in the US system: House members are up for election every 2 game years. Any bill, revenue bills included, can start in either chamber. The Speaker of the House is elected by House members and gets +3 actions on top of the seat; Majority and Minority Leaders get +2 and Whips +1.

### Governor

| Field | Value |
|---|---|
| Won by | State general election |
| Term | 4 years (192 turns) |
| Action bonus | +2/turn |
| Party strength weight | 1.0 |
| Sub-national | Yes |

Governors sign or veto state bills and control their state's executive. The 1.0 party-strength weight belongs to the governor's race, scaling that race's vote pool for every candidate; holding the office does not add weight to your other races. Governors are a strong stepping stone to Senate.

### State Senator

| Field | Value |
|---|---|
| Won by | State general election |
| Term | 4 years (192 turns) |
| Action bonus | +1/turn |
| Party strength weight | 0.85 |
| Sub-national | Yes |

State Senators vote on state-level legislation and fill the state legislature. Controlling a state legislative majority allows your party to pass state bills more easily.

### Federal Reserve Chair

| Field | Value |
|---|---|
| Won by | Presidential nomination to the chair seat, confirmed by the Senate, or the chair draw when the seat is vacant |
| Term | 4 years (192 turns) |
| Action bonus | +3/turn |
| Party strength weight | 0 (non-political) |

The Fed Chair proposes US rate moves to the seven-seat FOMC, which affect bond yields, corporate borrowing costs, and the USD exchange rate. This is the highest action-bonus non-executive office. A new world opens with seven technocrat governors. When a chair or governor seat's term ends it falls vacant and waits for a presidential nomination and a Senate vote, or, for the chair seat, the chair draw; the engine never restocks a seat or seats a caretaker chair. See [FOMC / Rate-Setting Board](/wiki/fomc).

### US Cabinet positions

Cabinet members are nominated by the President and confirmed by the Senate, except the White House Chief of Staff. A Cabinet seat adds +1 action per turn and the 1.5 national influence tier (0.75 while acting). The 15 department secretaries, in succession order:

| # | Position |
|---|---|
| 1 | Secretary of State |
| 2 | Secretary of the Treasury |
| 3 | Secretary of Defense |
| 4 | Attorney General |
| 5 | Secretary of the Interior |
| 6 | Secretary of Agriculture |
| 7 | Secretary of Commerce |
| 8 | Secretary of Labor |
| 9 | Secretary of Health, Education, and Welfare (HHS after the Education Act splits Education off) |
| 10 | Secretary of Housing and Urban Development |
| 11 | Secretary of Transportation |
| 12 | Secretary of Energy |
| 13 | Secretary of Education |
| 14 | Secretary of Veterans Affairs |
| 15 | Secretary of Homeland Security |

Two cabinet-rank White House seats were added from 1946: the Director of Central Intelligence, and the White House Chief of Staff, who is appointed by the President alone with no Senate vote and is not in the line of succession.

The Secretary of the Treasury is the Finance Minister equivalent and can authorize FX Reserve Transfers.

---

## United Kingdom

The UK uses a **parliamentary system**. The Prime Minister emerges from a Commons majority, not direct election. Commons and Regional Council seats are contested as one multi-seat race per region, allocated proportionally by vote share; see [United Kingdom](/wiki/uk-overview).

### Prime Minister

| Field | Value |
|---|---|
| Won by | Appointed as leader of the party/coalition holding a Commons majority (326+ seats) |
| Term | No fixed term (parliamentary system) |
| Action bonus | +4/turn |
| Party strength weight | 1.0 |

The PM is the head of government. No direct election: you must become your party's leader and your party must control the Commons. Snap elections can be called by the PM. National approval is computed from the country's condition, not the PM's favorability.

### Member of Parliament (Commons)

| Field | Value |
|---|---|
| Won by | Regional multi-seat general election |
| Term | Up to 5 years (variable, parliamentary dissolution) |
| Action bonus | +1/turn |
| Party strength weight | 0.85 |
| Chamber | House of Commons (650 seats; 625 in the 1953 preset) |

The primary legislature. Three candidates advance from UK primaries (vs 1 in the US), making primaries more competitive. All seats are contested in each general election (no staggering).

### Regional Councillor

| Field | Value |
|---|---|
| Won by | Regional Council general election |
| Term | Up to 5 years |
| Action bonus | +1/turn |
| Party strength weight | 0.85 |
| Sub-national | Yes |

Regional Councillors represent UK nations and regions in devolved assemblies. Regional legislation is signed by that region's First Minister or Mayor where one exists.

### First Minister (Scotland, Wales, Northern Ireland) and Mayor of London

| Field | Value |
|---|---|
| Won by | Regional executive election in that nation or in London |
| Term | 4 years (192 turns) |
| Action bonus | +2/turn |
| Party strength weight | 1.0 |
| Sub-national | Yes |

The head of a devolved government inside the UK, or London's mayor. English regions outside London have no devolved executive. If Scotland or Wales secedes, its First Minister becomes a national head of government with +4 actions. Source: \`src/lib/countries/uk/institutionsFacts.ts\`, \`src/lib/countries/sco/institutionsFacts.ts\` and \`src/lib/countries/wal/institutionsFacts.ts\`.

### Governor of the Bank of England

| Field | Value |
|---|---|
| Won by | Central bank chair selection (PM nomination pool) |
| Term | 4 years |
| Action bonus | +3/turn |
| Party strength weight | 0 (non-political) |

Sets UK interest rates as a single governor (no rate committee). In a world that opens before 1997 the Treasury sets Bank Rate until Parliament legislates independence. Equivalent role to the Fed Chair in the US.

---

## Germany

Germany uses a **parliamentary system** with **mixed-member proportional representation (AMS)** for the Bundestag. This makes third parties far more viable than in FPTP countries. The Bundesrat (upper house) is appointed by state governments, not elected.

### Chancellor

| Field | Value |
|---|---|
| Won by | Elected by Bundestag majority after federal election |
| Term | 4 years (legislative term) |
| Action bonus | +4/turn |
| Party strength weight | 1.0 |

Germany's head of government. The Chancellor is elected by a Bundestag majority vote, not by direct election. Coalition governments are common given AMS proportionality. National approval is computed from the country's condition, not the Chancellor's favorability.

### Member of Bundestag (MdB)

| Field | Value |
|---|---|
| Won by | Bundestag election (AMS proportional) |
| Term | 4 years (192 turns) |
| Action bonus | +1/turn |
| Party strength weight | 0.85 |
| Chamber | Bundestag (630 seats in the modern preset; 487 in the 1953 preset) |

The German lower house. AMS means seats are allocated proportional to party vote share, so winning a constituency vote doesn't guarantee you a seat: list ranking matters too. Third parties regularly win seats.

### Minister-President

| Field | Value |
|---|---|
| Won by | State-level election |
| Term | 5 years (240 turns) |
| Action bonus | +2/turn |
| Party strength weight | 1.0 |
| Sub-national | Yes |

The chief executive of a German state (Land). Equivalent to a US Governor. Signs state legislation and controls state executive functions.

### Member of the Landtag

| Field | Value |
|---|---|
| Won by | Landtag election |
| Term | 5 years |
| Action bonus | +1/turn |
| Party strength weight | 0.85 |
| Sub-national | Yes |

A member of a German state parliament.

### President of the ECB

| Field | Value |
|---|---|
| Won by | Central bank chair selection |
| Term | 4 years |
| Action bonus | +3/turn |
| Party strength weight | 0 |

The ECB is a **shared central bank**: the European Central Bank governs the Euro for both Germany and any other Eurozone countries in the game. Setting ECB interest rates affects EUR across all countries using that currency.

---

## Japan

Japan uses a **parliamentary system** with two elected chambers. The Shūgiin (lower house) can be dissolved and is where PM confidence is established. The Sangiin (upper house) has staggered elections and cannot be dissolved.

### Prime Minister

| Field | Value |
|---|---|
| Won by | Elected by Shūgiin majority after election |
| Term | No fixed term (parliamentary system) |
| Action bonus | +4/turn |
| Party strength weight | 1.0 |

Head of government. Must hold a Shūgiin confidence majority (233+ seats). The Shūgiin can be dissolved for snap elections. National approval is computed from the country's condition, not the PM's favorability.

### Member of the House of Representatives (Shūgiin)

| Field | Value |
|---|---|
| Won by | Regional multi-seat election, seats split by largest remainder |
| Term | Up to 4 years (variable, snap elections allowed) |
| Action bonus | +1/turn |
| Party strength weight | 0.85 |
| Chamber | Shūgiin (465 seats) |

Three candidates advance from JP primaries per party (same as UK). This is the confidence-giving chamber: PM survival depends on Shūgiin support.

### Member of the House of Councillors (Sangiin)

| Field | Value |
|---|---|
| Won by | Regional multi-seat election, seats split by largest remainder |
| Term | 6 years (288 turns, half contested every 3 years) |
| Action bonus | +1/turn |
| Party strength weight | 0.85 |
| Chamber | Sangiin (248 seats) |

Staggered 6-year terms, 124 seats contested per cycle (2 classes). The Sangiin **cannot be dissolved**: snap elections do not affect Sangiin seats. The Sangiin revises legislation but cannot override the Shūgiin on confidence matters.

### Governor (Japan)

| Field | Value |
|---|---|
| Won by | Regional election |
| Term | 4 years (192 turns) |
| Action bonus | +2/turn |
| Party strength weight | 1.0 |
| Sub-national | Yes |

Japan's regional chief executives. Signs regional legislation; controls regional budget allocations.

### Regional Councillor (Japan)

| Field | Value |
|---|---|
| Won by | Regional council election |
| Term | 4 years |
| Action bonus | +1/turn |
| Party strength weight | 0.85 |
| Sub-national | Yes |

A member of a Japanese regional council.

### Governor of the Bank of Japan

| Field | Value |
|---|---|
| Won by | Central bank chair selection (PM nomination pool) |
| Term | 4 years (192 turns) |
| Action bonus | +3/turn |
| Party strength weight | 0 |

Sets Japanese interest rates (BoJ default prime rate: 1.0%, the lowest in the game). Controls JPY monetary policy.

---

## Where to go next

[Advanced Strategy](/wiki/advanced-strategy) turns these tables into career arcs, and [Multi-Country Play](/wiki/multi-country-play) covers the other countries. The vote math is in [Reference: Formulas](/wiki/reference-formulas) and [Election Mechanics](/wiki/election-mechanics). Parliamentary dissolution for the UK, JP and DE is in [Snap Elections](/wiki/snap-elections).
`;
