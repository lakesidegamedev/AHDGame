export const multiCountryPlayContent = `# Multi-Country Play

Your character belongs to one country, but your money does not have to. The world runs a roster of playable countries that depends on the era: the United States in every era, the United Kingdom in the earlier presets, the Soviet Union in the 1953 and 1979 presets, Japan in some later presets, and Canada alongside the United States in 2027. The United Kingdom, Germany, Japan, China, Russia, France, Brazil, Ukraine, Poland, Turkey, Italy, Sweden and Nigeria run as computer-run simulations in 2027. Countries such as Ireland, Spain, Austria and the rest of the background economies run as economies you can browse and invest in, and a country can be switched on for players during a world's life. Each has its own political system, legislature, election rules, and currency (some countries share one, such as the pound or the euro). The rest of the world is simulated: autonomous governments there legislate, trade, and conduct foreign policy on their own. This page covers what being locked to a country means, how the systems differ, and where your economic holdings cross borders.

## One character, one country

Every character is locked to a single country when you create them. This determines:

- Which country's elections you can enter
- Which legislature you can vote in
- Which party registry you join
- Which regional bills you can propose and vote on
- Which country's currency your government income is paid in

**You can relocate your character to a different country.** Relocation resets your national influence, and it resets your party and party influence only if the move takes you outside that party's reach. There is a 72-turn cooldown between moves, so it is a real reset, not a free swap. Ordinary accounts can have one active character in standard worlds. To build a political presence in another country, relocate your character or coordinate with another player. Test worlds can allow more active characters.

However, economic investments (corporations, bonds, forex positions) cross country lines freely.

## How each country is governed

| Country | System | Legislature | Executive | Election method |
|---|---|---|---|---|
| United States | Presidential | Congress (Senate + House) | President (chosen by the electoral college) | Senate by FPTP in staggered classes; House by Hare-quota proportional vote share |
| United Kingdom | Parliamentary | Parliament (Commons + Lords) | Prime Minister (confidence of Commons) | Regional multi-seat races split by largest remainder; snap elections allowed |
| Germany | Parliamentary | Bundestag (+ Bundesrat) | Chancellor (confidence of Bundestag) | Mixed-member proportional (AMS) |
| Japan | Parliamentary | Kokkai (Shūgiin + Sangiin) | Prime Minister (confidence of Shūgiin) | Regional multi-seat races split by largest remainder; snap elections allowed |
| China | One-party state | National People's Congress (delegate-elected) | Premier (elected by NPC delegates) | One-party elections; approved/banned regime tiers; regime can collapse |
| Ireland | Parliamentary | Oireachtas (Dáil + Seanad) | Taoiseach (confidence of Dáil); Uachtarán (directly elected, ceremonial head of state) | Hare-quota multi-seat allocation; snap elections allowed |
| Brazil | Presidential | National Congress (Chamber + Senate) | President (directly elected, 2-term cap) | Open-list PR chamber, staggered FPTP senate |
| Nigeria | Presidential | National Assembly (House + Senate) | President (directly elected, 2-term cap) | Multi-seat races in each of the six zones, split by largest remainder |
| Soviet Union / East Germany / Eastern bloc | One-party state | Supreme Soviet (bicameral) / Volkskammer | Premier or General Secretary chosen through the ruling party (USSR: nominated by a party chair, confirmed by Soviet of the Union deputies) | Only ruling and approved parties stand; regime can collapse |

Parliamentary systems (UK, DE, JP, IE) form governments through legislative confidence rather than direct election. No one runs "for Prime Minister" / "Taoiseach" / "Chancellor" directly - you win a seat, your party wins a majority (or coalition), and the party leader is appointed. Ireland also elects a separate ceremonial head of state, the Uachtarán, on a 7-year nationwide ballot. The 1.0 simulation resolves that race from first-preference totals; ranked transfer fidelity is planned as a later electoral-system upgrade.

China was the first one-party state modelled and the pattern is generic: see [One-Party States](/wiki/one-party-states) for how regime tiers, ruling-party confidence, liberalization reforms, and regime collapse work in one-party states (ruling-party confidence runs only in China, the Soviet Union and East Germany).

## Reaching the top in a parliamentary country

In the UK, Germany, Japan, and Ireland, the path to executive power is:

1. Win a Commons / Bundestag / Shūgiin / Dáil seat in your home region.
2. Your party accumulates seats through elections.
3. If your party reaches a majority (UK: 326, DE: 316, JP: 233, IE: 81 seats) or can form a confidence coalition, the party leader is appointed PM / Chancellor / Taoiseach.
4. Compete for party leadership through internal elections.

**Snap elections** (UK, JP, DE, IE): The government can dissolve the lower chamber and call early elections. In UK, snap elections can be triggered by the PM; in JP, by the PM dissolving the Shūgiin; in DE, by the Chancellor dissolving the Bundestag; in IE, by the Taoiseach dissolving the Dáil. The Sangiin (JP upper house) and Bundesrat (DE upper house) cannot be dissolved. Snap elections run on a short 48 hour window; the dissolution rules are in [Snap Elections](/wiki/snap-elections).

**Germany's AMS system** means seat allocation is proportional to party vote share nationally, not just by constituency wins. Third parties are far more viable in Germany than in FPTP countries.

**Ireland's multi-seat constituencies** use Hare-quota largest-remainder allocation in the live resolver. This makes coalition government the norm rather than the exception. Ireland also separately elects a ceremonial **Uachtarán na hÉireann** (President of Ireland) on a 7-year, two-term-limited nationwide ballot.

## China and the one-party states

China is a one-party state with three party tiers: the ruling Chinese Communist Party (CCP), approved opposition parties (CDL, CNDCA), and banned parties (a party a player founds there starts out banned). The Premier is elected by NPC delegates rather than by a direct national vote.

Critically, the regime is **not immortal**: sustained mismanagement, repression, or unpopular policy degrades two coupled scalars (popular legitimacy + party confidence) that escalate through a four-stage chain ending in regime collapse and forced conversion to a multi-party parliamentary system. The Premier has access to liberalization reforms and can announce a voluntary constitutional convention as an off-ramp. See [One-Party States](/wiki/one-party-states) for the full mechanics.

## Money that crosses borders

### Corporations across countries

Corporations are created within a country's economy and hold their capital in that country's currency. Your account can own one corporation at a time, even across several characters, but you can buy shares and bonds of corporations in any country.

### Sovereign bonds

The bond market supports sovereign bonds issued by national governments. A character in the US can hold UK, DE, and JP government bonds. Bond yields, credit ratings, and default risk all vary by country economic health, tracked in the national metrics.

### Currency exchange (Forex)

When Forex is enabled for the game world, characters can trade between every floating currency in the world: USD, GBP, EUR or the pre-euro marks and punts, JPY, CNY, BRL, NGN and the rest of the live set. Planned economies fix their official rate and do not trade on the open market. Exchange rates shift based on:

- Trade growth (tracked in federal budgets)
- National inflation and GDP growth
- Interest rate differentials between central banks
- Player and central bank trading flow

A character invested in both US and JP politics might also hold JPY positions, betting on Japan's economic trajectory. Central bank chair roles (Fed, Bank of England, ECB, Bank of Japan) give bonus actions and influence over interest rates.

### Cross-border legislation

Every bill is national or regional; no bill writes another country's metrics directly. Cross-border effects come through trade: a tariff bill can target one country, one category of goods, or every partner, which changes what foreign producers can sell into your market. Watch the legislation feed across countries to spot these.

## Working with players in other countries

Since individual characters are country-locked, multi-country play typically means players coordinating across the same party's different national branches (where they exist) or through separate informal coordination:

- **Party coordination:** Establish the same party in multiple countries and coordinate platforms. UK Labour and German SPD can run compatible economic platforms to create aligned demographics in both countries.
- **Economic coordination:** A player in each country can synchronize legislation to benefit shared corporations (e.g., both countries passing favorable tech sector policies).
- **Forex coordination:** If one player controls the Bank of England and another controls the Federal Reserve, they can coordinate interest rate decisions to influence the USD/GBP exchange rate.

## Finding each country in the game

Each country has its own navigation hub:

- **US:** \`/dashboard\` (home), \`/country/us\`
- **UK:** \`/country/uk\`
- **Germany:** \`/country/de\`
- **Japan:** \`/country/jp\`
- **China:** \`/country/cn\`
- **Ireland:** \`/country/ie\`
- **Brazil:** \`/country/br\`
- **Nigeria:** \`/country/ng\`
- **Soviet Union:** \`/country/ru\`
- **East Germany:** \`/country/dd\`

Each hub includes the legislature, executive, map, parties, and legislation pages for that country.

## See also

[Reference: Offices](/wiki/reference-offices) has the office tables for every country, [Advanced Strategy](/wiki/advanced-strategy) covers career arcs, and [Endgame Goals](/wiki/endgame-goals) covers long-term objectives across countries.
`;
