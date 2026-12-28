/**
 * Omniatlas-style political map colors and border hierarchy for the /world globe.
 * Reference palette: https://omniatlas.com/blogs/about/omniatlas-colors/
 * Pure presentation helpers: no database, clock, rng, or routing side effects.
 */

const ERA_POLITICAL_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "1953-default": {
    RU: "#9966cc", // Soviet Union
    DD: "#996666", // East Germany
    DE: "#999999", // West Germany
    CN: "#ffcc33",
    TW: "#009999", // Chinese Nationalists / KMT
  },
  "1979-default": {
    RU: "#9966cc", // Soviet Union
    DD: "#996666", // East Germany
    DE: "#999999", // West Germany
    CN: "#ffcc33",
    TW: "#009999", // Chinese Nationalists / KMT
  },
};

/**
 * Distinct Omniatlas colors for registered game countries and major powers.
 * Pure/bright colors represent major empires and powers; secondary/muted shades
 * come straight from Omniatlas's published palette table.
 */
export const POLITICAL_COUNTRY_COLORS: Readonly<Record<string, string>> = {
  // Core Omniatlas major powers (exact hexes from omniatlas-colors)
  US: "#66cc33",
  UK: "#ff6699",
  FR: "#3366ff",
  DE: "#999999",
  RU: "#9966cc",
  CN: "#ffcc33",
  TW: "#009999",
  JP: "#cc6600",
  IT: "#339900",
  ES: "#cccc00",
  AT: "#ff6633",
  IN: "#ff9933",
  IR: "#669999",
  TR: "#336699",
  SE: "#3399cc",
  NO: "#cc99cc",
  DK: "#cc3333",
  NL: "#ff9900",
  BE: "#cc33cc",
  PT: "#33cc66",
  EG: "#99cc00",
  IL: "#6699cc",
  OM: "#339966",
  // Additional game & regional nations mapped to Omniatlas palette entries
  AR: "#ffcc66",
  AU: "#ffcc66",
  BG: "#ffcc66",
  BR: "#ffcc99",
  CA: "#cc9966",
  CL: "#996666",
  CU: "#ffcc66",
  DD: "#996666",
  ET: "#ffcc66",
  FI: "#ffcc66",
  GR: "#ffcc99",
  GT: "#cccc66",
  HU: "#cc9933",
  IE: "#669966",
  JO: "#ff9966",
  KH: "#cc9966",
  KR: "#ffcc99",
  LA: "#999933",
  MM: "#996600",
  MX: "#cc9966",
  NG: "#999933",
  NI: "#cccc66",
  PA: "#cc9966",
  PL: "#ffcc99",
  RO: "#ff9966",
  SA: "#cccc66",
  TH: "#ffcc99",
  UKR: "#cccc99",
  VE: "#996633",
  YE: "#ffcc99",
  ZA: "#cc9933",
  AF: "#996666",
  BLR: "#996633",
  BAL: "#996666",
  CS: "#cc9933",
  YU: "#cc6666",
  SCO: "#ff6699",
  WAL: "#ff6699",
  QC: "#cc9966",
  AB: "#cc9999",
  RTX: "#cc6633",
  RCA: "#cc9966",
  NEN: "#66cc33",
};

/** Exact Omniatlas colors matched by lowercase Natural Earth country name. */
export const OMNIATLAS_NAME_COLORS: Readonly<Record<string, string>> = {
  "united states of america": "#66cc33",
  "united states": "#66cc33",
  "united kingdom": "#ff6699",
  france: "#3366ff",
  germany: "#999999",
  russia: "#9966cc",
  china: "#ffcc33",
  taiwan: "#009999",
  japan: "#cc6600",
  italy: "#339900",
  spain: "#cccc00",
  austria: "#ff6633",
  india: "#ff9933",
  iran: "#669999",
  turkey: "#336699",
  sweden: "#3399cc",
  norway: "#cc99cc",
  denmark: "#cc3333",
  netherlands: "#ff9900",
  belgium: "#cc33cc",
  portugal: "#33cc66",
  egypt: "#99cc00",
  israel: "#6699cc",
  oman: "#339966",
  brazil: "#ffcc99",
  argentina: "#ffcc66",
  australia: "#ffcc66",
  canada: "#cc9966",
  mexico: "#cc9966",
  greece: "#ffcc99",
  poland: "#ffcc99",
  "south korea": "#ffcc99",
  thailand: "#ffcc99",
  kazakhstan: "#ffcc99",
  bulgaria: "#ffcc66",
  cuba: "#ffcc66",
  ethiopia: "#ffcc66",
  finland: "#ffcc66",
  romania: "#ff9966",
  jordan: "#ff9966",
  switzerland: "#ff9966",
  somalia: "#ff9966",
  ecuador: "#ff9966",
  ukraine: "#cccc99",
  madagascar: "#cccc99",
  guatemala: "#cccc66",
  colombia: "#cc9999",
  iceland: "#cc9999",
  cameroon: "#cc9999",
  cambodia: "#cc9966",
  czechia: "#cc9933",
  "czech republic": "#cc9933",
  angola: "#cc9933",
  bolivia: "#cc9933",
  azerbaijan: "#cc6666",
  "bosnia and herz.": "#cc6666",
  "dominican rep.": "#cc6666",
  honduras: "#cc6633",
  indonesia: "#999966",
  lithuania: "#999966",
  algeria: "#999933",
  bangladesh: "#999933",
  "dem. rep. congo": "#999933",
  congo: "#999933",
  afghanistan: "#996666",
  albania: "#996666",
  chile: "#996666",
  estonia: "#996666",
  belarus: "#996633",
  botswana: "#996633",
  croatia: "#996633",
  nepal: "#996633",
  myanmar: "#996600",
  haiti: "#666633",
  mauritius: "#666633",
  rwanda: "#666600",
  luxembourg: "#666600",
  peru: "#cc9999",
  venezuela: "#996633",
  "south africa": "#cc9933",
  nigeria: "#999933",
  "saudi arabia": "#cccc66",
  pakistan: "#999966",
  vietnam: "#ff9966",
  philippines: "#cc9966",
  malaysia: "#cc6633",
  "new zealand": "#ffcc66",
  morocco: "#996666",
  libya: "#cccc99",
  sudan: "#999933",
  kenya: "#996633",
  tanzania: "#cccc66",
  iraq: "#cc9933",
  syria: "#996666",
  lebanon: "#996633",
  yemen: "#ffcc99",
  uzbekistan: "#cc9966",
  mongolia: "#9999cc",
  "north korea": "#ff9966",
  "sri lanka": "#cc9933",
  paraguay: "#cc9966",
  uruguay: "#ff9966",
  ireland: "#669966",
  hungary: "#cc9933",
  slovakia: "#cc9933",
  serbia: "#cc6666",
  latvia: "#996666",
  georgia: "#cc9933",
  armenia: "#ffcc66",
};

/**
 * Omniatlas secondary/brownish/muted palette for nations without an explicit
 * entry. Follows Omniatlas's rule of keeping smaller polities distinguishable
 * from bright major powers while avoiding dull grey land.
 */
const BACKGROUND_PALETTE: readonly string[] = [
  "#ffcc99",
  "#ffcc66",
  "#ff9966",
  "#cccc99",
  "#cccc66",
  "#cc9999",
  "#cc9966",
  "#cc9933",
  "#cc6666",
  "#cc6633",
  "#999966",
  "#999933",
  "#996666",
  "#996633",
  "#996600",
  "#993333",
  "#666633",
  "#996699",
  "#669966",
  "#9999cc",
];

function hashFeatureKey(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Resolve an Omniatlas-style political fill color for any country or background
 * feature on the globe. Never returns dull flat grey for unmapped land.
 */
export function resolvePoliticalFillColor(params: {
  countryId?: string;
  featureId: string;
  featureName?: string;
  preset?: string;
}): string {
  const { countryId, featureId, featureName, preset } = params;
  if (countryId) {
    const eraColor = preset ? ERA_POLITICAL_OVERRIDES[preset]?.[countryId] : undefined;
    if (eraColor) return eraColor;
    const named = POLITICAL_COUNTRY_COLORS[countryId];
    if (named) return named;
  }
  if (featureName) {
    const byName = OMNIATLAS_NAME_COLORS[featureName.trim().toLowerCase()];
    if (byName) return byName;
  }
  const seed = countryId ?? (featureName && featureName.trim() ? featureName : featureId);
  return BACKGROUND_PALETTE[hashFeatureKey(seed) % BACKGROUND_PALETTE.length];
}

export interface GlobeBorderStyle {
  stroke: string;
  strokeWidth: number;
  strokeDasharray?: string;
  isWarBorder: boolean;
  isPlayerHighlight: boolean;
}

export const GLOBE_BORDER_PALETTE = {
  playerPeace: "#fbbf24",
  playerWar: "#ef4444",
  aiWar: "#f97316",
  normal: "rgba(15, 23, 42, 0.72)",
} as const;

/** Border hierarchy: player+war, AI+war, player peace, normal. */
export function resolveGlobeBorderStyle(params: {
  isPlayer: boolean;
  isAtWar: boolean;
  isHovered?: boolean;
}): GlobeBorderStyle {
  const { isPlayer, isAtWar, isHovered } = params;
  if (isPlayer && isAtWar) {
    return {
      stroke: GLOBE_BORDER_PALETTE.playerWar,
      strokeWidth: isHovered ? 2.9 : 2.4,
      strokeDasharray: "5 2",
      isWarBorder: true,
      isPlayerHighlight: true,
    };
  }
  if (isAtWar) {
    return {
      stroke: GLOBE_BORDER_PALETTE.aiWar,
      strokeWidth: isHovered ? 2.4 : 1.9,
      strokeDasharray: "4 2",
      isWarBorder: true,
      isPlayerHighlight: false,
    };
  }
  if (isPlayer) {
    return {
      stroke: GLOBE_BORDER_PALETTE.playerPeace,
      strokeWidth: isHovered ? 2.5 : 1.95,
      isWarBorder: false,
      isPlayerHighlight: true,
    };
  }
  return {
    stroke: isHovered ? "#ffffff" : GLOBE_BORDER_PALETTE.normal,
    strokeWidth: isHovered ? 1.5 : 0.7,
    isWarBorder: false,
    isPlayerHighlight: false,
  };
}
