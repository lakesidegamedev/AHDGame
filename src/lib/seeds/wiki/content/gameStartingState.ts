export const gameStartingStateContent = `# Game Starting State

Before you pick a country, it helps to know what board you are stepping onto. Every world begins from a fixed opening: default parties, generated non-player politicians (NPPs), starting treasuries, national numbers, sovereign debt, regional sector specialties and a market in every sector. The opening you join decides which countries you can play, who sits in the legislatures and what the economy looks like.

## Which start date opens which countries

When a world is created, the game seeds one **era preset**. The preset sets the date, the historical seat counts, the party rosters that existed then, and which countries are open to players, which run as economies only and which are run by NPPs. Coverage is layered: a country open to players has a full political roster, while an economy-only country can have regions, budgets, currencies and trade without every player screen.

| Start date | What it opens for players | Notes |
| --- | --- | --- |
| 1953, early Cold War | United States, United Kingdom, Soviet Union, East Germany | The year Stalin died. Japan, China, West Germany, Brazil, Ireland and others run as economies. Democratic legislatures start vacant and a founding election fills them. One-party chambers start seated. |
| 1979, Cold War | United States, United Kingdom, Soviet Union, East Germany | China, Japan, West Germany, Brazil and Nigeria run as economies. The other simulated Warsaw Pact countries are run by NPPs. Legislatures start vacant and a founding election fills them. |
| 1991 | United States, United Kingdom, Japan | US 102nd Congress, the UK Commons elected in 1987, Japan after the 1990 election, Germany's 12th Bundestag. |
| 2019 | United States, United Kingdom, Japan | US 116th Congress, UK after the 2019 election, Germany, China and Ireland seated. Variants exist with no NPPs or no starting parties. |
| 2023 | United States, United Kingdom, Japan | US state data, budget and policies from January 2023, and the seated Congress is the 118th, seated in January 2023. Other countries use their 2019 data. |
| 2027 | United States, Canada | A projection with the latest completed elections. The United Kingdom, Germany, Japan, China, Russia, France, Brazil, Ukraine, Poland, Turkey, Italy, Sweden and Nigeria run as NPP-run full simulations. |

This is the roster at the start of a world. More countries can be opened to players later in a world's life, and the country picker in game is the authority. The era decides which countries and parties you can pick in [Create a Character](/wiki/create-a-character).

**Why it works this way:** a country is only opened to players when its political data is authored well enough to play. Other countries still run as economies, so trade, currencies and prices behave sensibly around you.

## Ideology scale

Economic and social positions each run from -5 to +5. Economic: -5 is far left and +5 is far right. Social: -5 is progressive and +5 is traditional or conservative. Starting platforms and NPP positions are set on this scale ([Party Ideology](/wiki/party-ideology)).

## What every opening seeds

- **Protected default parties**, with their platforms and starting treasuries ([Political Parties](/wiki/political-parties)), unless the world was started without parties.
- **Generated NPPs** ([NPP Behavior](/wiki/npp-behavior) starts from these seeds) who take their party's own economic and social position, plus randomised favorability, loyalty, ambition and stubbornness.
- **National budgets, debt, credit ratings, tax bases and currencies**, using that era's values where they are authored.
- **Regional demographics and metrics** for that era.
- **Market demand in all 15 sector types** in every region, with no corporation in it yet except where a command economy's state enterprises hold that market, and separate per-region capacity ceilings for extractable resources.

Parliamentary governments are assembled from the starting seats ([Coalition Formation](/wiki/coalition-formation)). The 1991 preset also anchors its first elections to the real post-1991 calendar (for example the 1992 US and UK elections and the 1994 Bundestag), and leaves out parties that did not exist yet (for example AfD, Die Linke and Reform UK).

## Reading the board for your country

Pick a country from the picker. A Cold War world is the only place to play the Soviet Union or East Germany. Then read the opening board for it.

\`\`\`starting-state-dashboard
\`\`\`

## Choosing a start region for business

The seeded sector markets and specialties are what [corporations](/wiki/corporations) compete for. Regional sector specialties add a starting margin bonus on top of the market: **+5 percentage points** for a region's primary specialty and **+2.5 percentage points** for its secondary. The dashboard's Specialties section lists them by region.

\`\`\`sector-seed-map
\`\`\`

Examples of the shape of the seeded markets in a 2019 world. The 1979, 1991, 2023 and 2027 openings apply one national sector mix to every region of a country, so regions differ there only by size:

- California leans heavily to technology and lightly to media. West Virginia leans to extraction.
- New York is strongest in financial services. Bavaria has a strong manufacturing seed.
- Tokyo and Kanto lean toward finance more than manufacturing.
- China's northwest opens around energy and extraction, while the east and south lean toward technology and manufacturing.
- Brazil splits sharply: Norte favors extraction, Centro-Oeste favors agriculture, and Sudeste favors finance and manufacturing.

Seeded market sizes are each region's GDP times its sector mix rather than an equal split, so a large technology market in California is large in absolute terms. A country with no authored mix for the era falls back to an even split.

You found an extraction corporation in West Virginia, where extraction is the primary specialty. A sector there earns the region's +5 percentage points. If extraction is also your corporation's own primary type, the type match adds another +5, for +10 percentage points on top of the base margin before other modifiers. The same sector in a region with no extraction specialty gets only the +5 from your type. Check the dashboard before you commit capital.

## Default parties and empty legislatures

- **Default parties are protected from cleanup.** They exist in every world that starts with parties and survive any treasury or membership. Only a reseed for a different era or a world reset can remove them. Player-founded parties are removed at turn time once they have no members, no sitting officials and no ratified or migrated charter.
- **Treasuries refill through party taxes.** Each turn, national and state parties take their tax rate from members' income, NPP members included. State parties with no players default to a small tax on their NPPs. A low-treasury party can still compete if players fund it.
- **Where a legislature starts empty,** the first elections fill it.

The opening board depends on the world's era preset and on which countries are open to players there, so check the country picker for the current world. Last checked 2026-10-29, version 1.18.0. Exact rules: [World and era systems (design)](https://docs.lakesidegames.net/design/world-and-era-systems-as-shipped.html)
`;
