/**
 * Era-specific theme configs for the sandbox landing and login page.
 * Each era defines globe visual style, copy, seed access map, and nations list.
 */

import {
  RP_ACTIVE_COUNTRIES,
  RP_DEMOTED_TO_BACKGROUND,
  isRpMode,
  type RegionMode,
} from "@/lib/world/rp/rpModeManifest";
import { tierFor, type ShippingPreset } from "@/lib/world/eraRoster";
import type { CountryId } from "@/lib/constants/countries";
import type { CountryTier } from "./countryTiers";
import type { EraId } from "@/lib/seeds/presetSelector";

export type { EraId };

export type EraAccess = {
  enabledForPlayers: boolean;
  economyPreview: boolean;
  status: "active" | "beta" | "coming-soon";
};

/** The seven bento tiles in the landing feature grid. */
export type EraTileKey =
  "stateMetrics" | "ballot" | "bills" | "industrial" | "markets" | "newsroom" | "centralBanks";

export type EraNation = {
  id: string;
  name: string;
  tier: "player" | "econ" | "npp" | "background";
};

/**
 * The broadcast lander: the hero framed as a news broadcast instead of the CRT
 * console `wireframeColor` draws. An era either has this or it doesn't.
 */
export type BroadcastLanderConfig = {
  /**
   * Country count per tier for the hero's tier key. When set, the key lists
   * only these tiers, with their counts.
   */
  tierCounts?: Partial<Record<CountryTier, number>>;
};

/** An off-site link under the hero. `labelKey` (in the `auth` namespace) wins over `label`. */
export type EraLink = { href: string; label: string; labelKey?: string };

export type EraConfig = {
  id: EraId;
  year: number;
  label: string;
  gameDate: string;
  /** Phosphor color for CRT wireframe mode. null = use enhanced ocean gradient. */
  wireframeColor: string | null;
  /** Tagline shown on the login page left panel. */
  loginTagline: string;
  heroHeadline: string;
  heroDek: string;
  primaryCta: string;
  secondaryCta: string;
  eraChips: string[];
  playSectionDek: string;
  /**
   * Per-tile body copy for the landing feature grid. Optional: anything left
   * out falls back to era-neutral copy in the landing page.
   *
   * These used to be hardcoded in the page with 1979 flavour baked in, so a
   * 1953 world advertised "the post-Watergate trust deficit" roughly two
   * decades before Watergate. Era colour belongs to the era config.
   */
  tileBodies?: Partial<Record<EraTileKey, string>>;
  /**
   * May contain `{playableCount}` where the number of open countries belongs.
   * Every one of these strings used to spell the count out by hand, so a
   * country opening silently made seven pieces of copy wrong at once. Resolve
   * with `resolveEraCopy` from `lib/marketing/marketedWorld`.
   */
  worldSectionDek: string;
  closingHeadline: string;
  closingDek: string;
  closingCta: string;
  footerTagline: string;
  accessMap: Record<string, EraAccess>;
  nations: EraNation[];
  /** Broadcast lander art direction. Absent means the CRT or plain globe. */
  broadcast?: BroadcastLanderConfig;
  /**
   * Off-site explainer for this era's world, linked under the hero copy. It
   * lives on the studio site, so the link opens in a new tab.
   */
  explainer?: EraLink;
  /** The studio news post that announced this world, linked beside the explainer. */
  newsPost?: EraLink;
  /**
   * How the country list groups its rows: by Cold War bloc (the default), or
   * by tier for a world where the tiers are the story.
   */
  rosterGrouping?: "bloc" | "tier";
  /** Globe rotation at first paint, `[-lon, -lat, 0]`. Defaults to the Mediterranean. */
  initialRotation?: [number, number, number];
};

/**
 * A curated roster entry: the display NAME and the order it appears in.
 *
 * The tier is no longer written here. It is derived from `ERA_ROSTER`, because
 * this file and the world-entity manifest used to disagree: the 1991 landing
 * page advertised Germany as playable while the manifest had it economy-only.
 * Names and ordering stay authored; access does not.
 */
const n = (id: string, name: string): { id: string; name: string } => ({ id, name });

const PLAYER: EraAccess = { enabledForPlayers: true, economyPreview: false, status: "active" };
const ECON: EraAccess = { enabledForPlayers: false, economyPreview: true, status: "beta" };
const NPP: EraAccess = { enabledForPlayers: false, economyPreview: false, status: "coming-soon" };

/** Access map for the curated roster, straight from `tierFor`. */
function accessFor(
  preset: ShippingPreset,
  curated: ReadonlyArray<{ id: string }>
): Record<string, EraAccess> {
  const out: Record<string, EraAccess> = {};
  for (const { id } of curated) {
    const tier = tierFor(preset, id as CountryId);
    if (tier === "player") out[id] = PLAYER;
    else if (tier === "econ") out[id] = ECON;
    else if (tier === "npp") out[id] = NPP;
    // A background country has no access record: the globe tiers it from the
    // manifest's background-macro roster, not as a named economy.
    // `latent` and `absent` are not shown on the landing page at all.
  }
  return out;
}

/** Display roster: curated name and order, derived tier, absent countries dropped. */
function nationsFor(
  preset: ShippingPreset,
  curated: ReadonlyArray<{ id: string; name: string }>
): EraNation[] {
  const out: EraNation[] = [];
  for (const { id, name } of curated) {
    const tier = tierFor(preset, id as CountryId);
    if (tier === "player" || tier === "econ" || tier === "npp" || tier === "background") {
      out.push({ id, name, tier });
    }
  }
  return out;
}

/** Countries per globe tier, for the hero key. Computer-run full simulations draw as Economic Powers. */
function tierCountsFor(
  preset: ShippingPreset,
  curated: ReadonlyArray<{ id: string; name: string }>
): Partial<Record<CountryTier, number>> {
  const counts: Partial<Record<CountryTier, number>> = {};
  const globeTier: Record<EraNation["tier"], CountryTier> = {
    player: "player",
    econ: "economic",
    npp: "economic",
    background: "background",
  };
  for (const nation of nationsFor(preset, curated)) {
    const tier = globeTier[nation.tier];
    counts[tier] = (counts[tier] ?? 0) + 1;
  }
  return counts;
}

/** Curated display roster for 1953: name and order only; tier is derived. */
const NATIONS_1953 = [
  n("UK", "United Kingdom"),
  n("FR", "France"),
  n("DE", "West Germany"),
  n("IT", "Italy"),
  n("RU", "Soviet Union"),
  n("DD", "East Germany"),
  n("PL", "Poland"),
  n("CS", "Czechoslovakia"),
  n("HU", "Hungary"),
  n("RO", "Romania"),
  n("BG", "Bulgaria"),
  n("YU", "Yugoslavia"),
  n("AT", "Austria"),
  n("GR", "Greece"),
  n("TR", "Turkey"),
  n("SE", "Sweden"),
  n("FI", "Finland"),
  n("IE", "Ireland"),
  n("US", "United States"),
  n("JP", "Japan"),
  n("CN", "China"),
] as const;

/** Curated display roster for 1979: name and order only; tier is derived. */
const NATIONS_1979 = [
  n("US", "United States"),
  n("UK", "United Kingdom"),
  n("RU", "Soviet Union"),
  n("FR", "France"),
  n("IT", "Italy"),
  n("ES", "Spain"),
  n("SE", "Sweden"),
  n("TR", "Turkey"),
  n("GR", "Greece"),
  n("AT", "Austria"),
  n("FI", "Finland"),
  n("DE", "West Germany"),
  n("JP", "Japan"),
  n("CN", "China"),
  n("BR", "Brazil"),
  n("IE", "Ireland"),
  n("DD", "East Germany"),
  n("PL", "Poland"),
  n("RO", "Romania"),
  n("YU", "Yugoslavia"),
  n("HU", "Hungary"),
  n("CS", "Czechoslovakia"),
  n("BG", "Bulgaria"),
  n("UKR", "Ukraine"),
  n("IN", "India"),
  n("AU", "Australia"),
  n("KR", "South Korea"),
  n("TW", "Taiwan"),
  n("SA", "Saudi Arabia"),
  n("IR", "Iran"),
  n("MX", "Mexico"),
  n("ZA", "South Africa"),
  n("BLR", "Belarus"),
  n("BAL", "Baltic Republics"),
] as const;

/** Curated display roster for 1991: name and order only; tier is derived. */
const NATIONS_1991 = [
  n("US", "United States"),
  n("UK", "United Kingdom"),
  n("DE", "Germany"),
  n("RU", "Russia"),
  n("FR", "France"),
  n("JP", "Japan"),
  n("CN", "China"),
  n("PL", "Poland"),
  n("CS", "Czechoslovakia"),
  n("HU", "Hungary"),
  n("RO", "Romania"),
  n("BG", "Bulgaria"),
  n("YU", "Yugoslavia"),
] as const;

/** Curated display roster for 1999: name and order only; tier is derived. */
const NATIONS_1999 = [
  n("US", "United States"),
  n("UK", "United Kingdom"),
  n("DE", "Germany"),
  n("FR", "France"),
  n("JP", "Japan"),
  n("CN", "China"),
  n("IT", "Italy"),
  n("RU", "Russia"),
] as const;

/** Curated display roster for 2007: name and order only; tier is derived. */
const NATIONS_2007 = [
  n("US", "United States"),
  n("UK", "United Kingdom"),
  n("DE", "Germany"),
  n("FR", "France"),
  n("JP", "Japan"),
  n("CN", "China"),
  n("BR", "Brazil"),
  n("IN", "India"),
  n("RU", "Russia"),
] as const;

/** Curated display roster for 2019: name and order only; tier is derived. */
const NATIONS_2019 = [
  n("US", "United States"),
  n("UK", "United Kingdom"),
  n("DE", "Germany"),
  n("FR", "France"),
  n("JP", "Japan"),
  n("CN", "China"),
  n("BR", "Brazil"),
  n("IN", "India"),
  n("RU", "Russia"),
] as const;

const NATIONS_2023 = NATIONS_2019;

/**
 * Curated display roster for 2027: name and order only; tier is derived. The
 * two player countries come first, then the twenty-one computer-run full
 * simulations (Poland starred player-eligible via enabledForPlayers without a
 * reseed), then the eight background countries.
 */
const NATIONS_2027 = [
  n("US", "United States"),
  n("CA", "Canada"),
  n("UK", "United Kingdom"),
  n("DE", "Germany"),
  n("JP", "Japan"),
  n("CN", "China"),
  n("RU", "Russia"),
  n("FR", "France"),
  n("BR", "Brazil"),
  n("UKR", "Ukraine"),
  n("PL", "Poland"),
  n("TR", "Turkey"),
  n("IT", "Italy"),
  n("SE", "Sweden"),
  n("NG", "Nigeria"),
  n("IN", "India"),
  n("AU", "Australia"),
  n("KR", "South Korea"),
  n("TW", "Taiwan"),
  n("SA", "Saudi Arabia"),
  n("IR", "Iran"),
  n("MX", "Mexico"),
  n("ZA", "South Africa"),
  n("AR", "Argentina"),
  n("ES", "Spain"),
  n("AT", "Austria"),
  n("FI", "Finland"),
  n("GR", "Greece"),
  n("IE", "Ireland"),
  n("HU", "Hungary"),
  n("RO", "Romania"),
  n("BG", "Bulgaria"),
] as const;

const ERA_2023: EraConfig = {
  id: "2023",
  year: 2023,
  label: "Current Era · 2023",
  gameDate: "January 2023",
  wireframeColor: null,
  loginTagline: "A political simulation set in 2023.",
  heroHeadline: "A political simulation set in 2023.",
  heroDek:
    "Inflation is cooling but hasn't broken. The Ukraine war has reshaped European security. AI is upending labor markets. Every real hour is a game week.",
  primaryCta: "Start playing",
  secondaryCta: "Explore the map",
  eraChips: [
    "AI Revolution",
    "Ukraine War",
    "Inflation",
    "De-Dollarization",
    "Green Transition",
    "Tech Regulation",
  ],
  playSectionDek:
    "Govern through an era of rapid technological change, geopolitical realignment, and fiscal pressure.",
  worldSectionDek:
    "{playableCount} of these nations are open to players. The rest run their own economies and politics. Drag the globe to explore.",
  closingHeadline: "Pick a country and a role.",
  closingDek: "A turn resolves every hour, and the world keeps running while you are offline.",
  closingCta: "Get started",
  footerTagline: "A persistent political and economic simulation with no seasonal resets.",
  accessMap: accessFor("2023-default", NATIONS_2023),
  nations: nationsFor("2023-default", NATIONS_2023),
};

export const ERA_CONFIGS: Record<EraId, EraConfig> = {
  "1953": {
    id: "1953",
    year: 1953,
    label: "Korean War · 1953",
    gameDate: "July 1953",
    wireframeColor: "#00e676",
    loginTagline:
      '"Every gun that is made, every warship launched, every rocket fired signifies, in the final sense, a theft from those who hunger and are not fed." · Dwight D. Eisenhower, "Chance for Peace" speech, April 1953',
    heroHeadline: "A political simulation set in 1953.",
    heroDek:
      "The Korean War draws to a close. Stalin is dead and the Soviet succession is unsettled. Every real hour is a game week. Navigate the first decade of the Cold War.",
    primaryCta: "Start playing",
    secondaryCta: "Explore the map",
    eraChips: [
      "Korean War",
      "Stalin's Death",
      "Early Cold War",
      "Nuclear Age",
      "Decolonization",
      "Marshall Plan",
    ],
    playSectionDek: "Build your party, contest elections, and shape post-war domestic policy.",
    tileBodies: {
      markets:
        "Trade commodities and currencies while exchange rates are held inside Bretton Woods bands.",
      centralBanks:
        "Set the prime rate and manage a line of credit inside a fixed-exchange-rate system.",
    },
    worldSectionDek:
      "{playableCount} of these nations are open to players. The rest run their own economies. Drag the globe to explore.",
    closingHeadline: "Pick a country and a role.",
    closingDek: "A turn resolves every hour, and the world keeps running while you are offline.",
    closingCta: "Get started",
    footerTagline: "A persistent political and economic simulation with no seasonal resets.",
    accessMap: accessFor("1953-default", NATIONS_1953),
    nations: nationsFor("1953-default", NATIONS_1953),
  },

  "1979": {
    id: "1979",
    year: 1979,
    label: "Cold War · 1979",
    gameDate: "April 1979",
    wireframeColor: "#00e676",
    loginTagline: '"Events, dear boy, events." · Harold Macmillan',
    heroHeadline: "A political simulation set in 1979.",
    heroDek:
      "Stagflation, oil shocks, and an ideological standoff. Every real hour is a game week. Play a nation, build a coalition, and see how the decade unfolds.",
    primaryCta: "Start playing",
    secondaryCta: "Explore the map",
    eraChips: [
      "Cold War",
      "Stagflation",
      "Oil Shock",
      "Iron Curtain",
      "Malaise",
      "Brezhnev Doctrine",
    ],
    playSectionDek: "Run for office, draft legislation, and manage the business of government.",
    worldSectionDek:
      "{playableCount} of these nations are open to players. The rest run their own economies. Drag the globe to explore.",
    closingHeadline: "Pick a country and a role.",
    closingDek: "A turn resolves every hour, and the world keeps running while you are offline.",
    closingCta: "Get started",
    footerTagline: "A persistent political and economic simulation with no seasonal resets.",
    accessMap: accessFor("1979-default", NATIONS_1979),
    nations: nationsFor("1979-default", NATIONS_1979),
  },

  "1991": {
    id: "1991",
    year: 1991,
    label: "Post-Cold War · 1991",
    gameDate: "January 1991",
    wireframeColor: null,
    loginTagline:
      '"The end of the Cold War is a victory for mankind, not for any one country." · Mikhail Gorbachev',
    heroHeadline: "A political simulation set in 1991.",
    heroDek:
      "The Soviet Union still holds together, but its republics are pressing for independence. Germany has recently reunified, and Europe's leaders are debating a single currency. Every real hour is a game week. Navigate the transition.",
    primaryCta: "Start playing",
    secondaryCta: "Explore the map",
    eraChips: [
      "Soviet Collapse",
      "New World Order",
      "Gulf War",
      "German Reunification",
      "Transition Economies",
      "NATO Expansion",
    ],
    playSectionDek:
      "Manage a post-Cold War economy, contest elections, and navigate a world in rapid transition.",
    worldSectionDek:
      "{playableCount} of these nations are open to players. The rest run their own economies. Drag the globe to explore.",
    closingHeadline: "Pick a country and a role.",
    closingDek: "A turn resolves every hour, and the world keeps running while you are offline.",
    closingCta: "Get started",
    footerTagline: "A persistent political and economic simulation with no seasonal resets.",
    accessMap: accessFor("1991-default", NATIONS_1991),
    nations: nationsFor("1991-default", NATIONS_1991),
    // Open over the Balkans so the old Soviet outline fills the right of the
    // first frame and the UK's chip clears the hero copy.
    initialRotation: [-24, -42, 0],
    broadcast: {},
    explainer: {
      href: "https://lakesidegames.net/ahd-1991/",
      label: "What's new in the 1991 world",
    },
  },

  "1999": {
    id: "1999",
    year: 1999,
    label: "Fin de Siècle · 1999",
    gameDate: "January 1999",
    wireframeColor: null,
    loginTagline: "A political simulation set in 1999.",
    heroHeadline: "A political simulation set in 1999.",
    heroDek:
      "The internet is transforming economies. The euro launches. The dot-com bubble is inflating. Every real hour is a game week. Govern at the end of a century.",
    primaryCta: "Start playing",
    secondaryCta: "Explore the map",
    eraChips: ["Y2K", "Dot-Com Boom", "Euro Launch", "Kosovo", "WTO Protests", "Third Way"],
    playSectionDek:
      "Manage a booming economy, navigate a tech revolution, and set policy for a new millennium.",
    worldSectionDek:
      "{playableCount} of these nations are open to players. The rest run their own economies. Drag the globe to explore.",
    closingHeadline: "Pick a country and a role.",
    closingDek: "A turn resolves every hour, and the world keeps running while you are offline.",
    closingCta: "Get started",
    footerTagline: "A persistent political and economic simulation with no seasonal resets.",
    accessMap: accessFor("1999-default", NATIONS_1999),
    nations: nationsFor("1999-default", NATIONS_1999),
  },

  "2007": {
    id: "2007",
    year: 2007,
    label: "Pre-Crisis · 2007",
    gameDate: "January 2007",
    wireframeColor: null,
    loginTagline: "A political simulation set in 2007.",
    heroHeadline: "A political simulation set in 2007.",
    heroDek:
      "Credit is cheap and leverage is high. The housing market shows cracks. Iraq and Afghanistan grind on. Every real hour is a game week.",
    primaryCta: "Start playing",
    secondaryCta: "Explore the map",
    eraChips: [
      "Credit Bubble",
      "Iraq War",
      "BRICs Rise",
      "iPhone Launch",
      "Climate Debate",
      "Energy Security",
    ],
    playSectionDek:
      "Manage an overleveraged economy, contest a polarized electorate, and navigate a shifting geopolitical order.",
    worldSectionDek:
      "{playableCount} of these nations are open to players. The rest run their own economies and politics. Drag the globe to explore.",
    closingHeadline: "Pick a country and a role.",
    closingDek: "A turn resolves every hour, and the world keeps running while you are offline.",
    closingCta: "Get started",
    footerTagline: "A persistent political and economic simulation with no seasonal resets.",
    accessMap: accessFor("2007-default", NATIONS_2007),
    nations: nationsFor("2007-default", NATIONS_2007),
  },

  "2019": {
    id: "2019",
    year: 2019,
    label: "Populist Wave · 2019",
    gameDate: "January 2019",
    wireframeColor: null,
    loginTagline: "A political simulation set in 2019.",
    heroHeadline: "A political simulation set in 2019.",
    heroDek:
      "Brexit is unresolved. Trade wars are accelerating. Populist movements are reshaping domestic politics across the democratic world. Every real hour is a game week.",
    primaryCta: "Start playing",
    secondaryCta: "Explore the map",
    eraChips: ["Brexit", "Trade War", "Populism", "Climate Crisis", "Social Media", "Hong Kong"],
    playSectionDek:
      "Navigate polarized electorates, manage trade policy, and govern in an era of institutional distrust.",
    worldSectionDek:
      "{playableCount} of these nations are open to players. The rest run their own economies and politics. Drag the globe to explore.",
    closingHeadline: "Pick a country and a role.",
    closingDek: "A turn resolves every hour, and the world keeps running while you are offline.",
    closingCta: "Get started",
    footerTagline: "A persistent political and economic simulation with no seasonal resets.",
    accessMap: accessFor("2019-default", NATIONS_2019),
    nations: nationsFor("2019-default", NATIONS_2019),
  },

  "2023": ERA_2023,
  "2027": {
    id: "2027",
    year: 2027,
    label: "Automation Age · 2027",
    gameDate: "January 2027",
    wireframeColor: null,
    loginTagline: "A political simulation set in 2027.",
    heroHeadline: "A political simulation set in 2027.",
    heroDek:
      "Automation is changing work, the population is ageing and the climate is under pressure. The United States and Canada are open to players, and the world runs on to 2050. Every real hour is a game week.",
    primaryCta: "Start playing",
    secondaryCta: "Explore the map",
    eraChips: [
      "Automation",
      "Climate Pressure",
      "Cyber Operations",
      "Treaty Trade",
      "Ageing Populations",
      "Quebec Question",
    ],
    playSectionDek:
      "Run for office in the United States or Canada, pass laws on AI, energy and pensions, and steer a country through the decades to 2050.",
    tileBodies: {
      stateMetrics:
        "Track demographics, unemployment and public trust in every US state and every Canadian province and territory.",
      ballot:
        "Run for the House, Senate, governor or a state legislature, or for the House of Commons and the legislatures of Canada's thirteen provinces and territories.",
      bills:
        "Draft bills on AI liability, data protection, housing supply or an automation tax, and carry them through Congress or Parliament.",
      markets:
        "Trade commodities and currencies, the Canadian dollar and the modern Turkish lira included, and 10 and 30 year government bonds.",
    },
    worldSectionDek:
      "{playableCount} of these nations are open to players. The United Kingdom, Germany, Japan, China, Russia, France, Brazil, Ukraine, Poland, Turkey, Italy, Sweden, Nigeria, India, Australia, South Korea, Taiwan, Saudi Arabia, Iran, Mexico and South Africa run full simulations of their own, and eight more run in the background. Drag the globe to explore.",
    closingHeadline: "Pick a country and a role.",
    closingDek: "A turn resolves every hour, and the world keeps running while you are offline.",
    closingCta: "Get started",
    footerTagline: "A persistent political and economic simulation with no seasonal resets.",
    accessMap: accessFor("2027-default", NATIONS_2027),
    nations: nationsFor("2027-default", NATIONS_2027),
    // Open over the western Atlantic: the two player countries clear of the
    // hero copy on the day side, Europe's lit cities past the terminator.
    initialRotation: [48, -30, 0],
    broadcast: {
      tierCounts: tierCountsFor("2027-default", NATIONS_2027),
    },
    explainer: {
      href: "https://lakesidegames.net/ahd-2027/",
      label: "The 2027 world",
      labelKey: "landing.world2027.overview",
    },
    newsPost: {
      href: "https://lakesidegames.net/news/state-of-the-game-november-2026/",
      label: "State of the Game, November 2026",
      labelKey: "landing.world2027.stateOfTheGame",
    },
    rosterGrouping: "tier",
  },
};

const RP_ACTIVE_SET: ReadonlySet<string> = new Set(RP_ACTIVE_COUNTRIES);
const RP_DEMOTED_SET: ReadonlySet<string> = new Set(RP_DEMOTED_TO_BACKGROUND);

const NATIONS_2027_REALPOLITIK: EraNation[] = [
  ...RP_ACTIVE_COUNTRIES.map((id) => ({
    id,
    name: NATIONS_2027.find((entry) => entry.id === id)?.name ?? id,
    tier: "player" as const,
  })),
  ...NATIONS_2027.filter(
    (entry) => RP_DEMOTED_SET.has(entry.id) || !RP_ACTIVE_SET.has(entry.id)
  ).map((entry) => ({ id: entry.id, name: entry.name, tier: "background" as const })),
];

const ACCESS_2027_REALPOLITIK: Record<string, EraAccess> = Object.fromEntries(
  RP_ACTIVE_COUNTRIES.map((id) => [id, PLAYER])
);

const ERA_2027_REALPOLITIK: EraConfig = {
  id: "2027",
  year: 2027,
  label: "Realpolitik Mode · 2027",
  gameDate: "January 2027",
  wireframeColor: null,
  loginTagline: "A geopolitical simulation set in 2027. Twenty open nations in Realpolitik Mode.",
  heroHeadline: "A World Divided.",
  heroDek:
    "Twenty open nations, twenty-eight macro-regions, and every major power in play. Steer democracies, parliaments, and one-party states through automation, climate pressure, and great-power rivalry to 2050. Every real hour is a game week.",
  primaryCta: "Sign in with A House Divided",
  secondaryCta: "Explore the map",
  eraChips: [
    "A World Divided",
    "20 Open Nations",
    "28 Macro-Regions",
    "Bilateral Diplomacy",
    "Great-Power Rivalry",
    "Global Crises",
  ],
  playSectionDek:
    "Run for office, lead a cabinet, or command a one-party state across twenty playable nations, from Washington and Beijing to Tokyo, Delhi, and Riyadh.",
  tileBodies: {
    stateMetrics:
      "Track demographics, unemployment, and public trust across 28 macro-regions spanning 20 active powers.",
    ballot:
      "Contest national leadership and legislatures across presidential, parliamentary, and one-party political systems.",
    bills:
      "Draft legislation on AI, energy, sanctions, defense, and trade, then push it through Congress, Parliament, or state organs.",
    markets:
      "Trade global commodities, sovereign bonds, currencies, and state-owned enterprises across twenty interconnected economies.",
  },
  worldSectionDek:
    "{playableCount} major powers are open to players across 28 macro-regions, with Canada, Poland, Sweden, and the rest of the world simulated as background economies. Drag the globe to explore.",
  closingHeadline: "Pick a nation and enter the world.",
  closingDek: "A turn resolves every hour, and twenty powers keep moving while you are offline.",
  closingCta: "Sign in with A House Divided",
  footerTagline: "A World Divided — a 2027 global simulation by Lakeside Games.",
  accessMap: ACCESS_2027_REALPOLITIK,
  nations: NATIONS_2027_REALPOLITIK,
  initialRotation: [-15, -24, 0],
  broadcast: {
    tierCounts: { player: 20, background: 12 },
  },
  rosterGrouping: "tier",
};

/** Return the config for the given year and optional region mode. */
export function getEraConfig(year: number | string, regionMode?: RegionMode): EraConfig {
  const key = String(year) as EraId;
  if (key === "2027" && isRpMode(regionMode)) {
    return ERA_2027_REALPOLITIK;
  }
  return ERA_CONFIGS[key] ?? ERA_CONFIGS["1979"];
}
