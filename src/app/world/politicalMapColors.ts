/**
 * Paradox-style political map colors and border hierarchy for the /world globe.
 * Pure presentation helpers: no database, clock, rng, or routing side effects.
 */

const ERA_POLITICAL_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "1953-default": { RU: "#9b3333", DD: "#5a7a5c" },
  "1979-default": { RU: "#9b3333", DD: "#5a7a5c" },
};

/** Iconic grand-strategy national colors for registered game countries. */
export const POLITICAL_COUNTRY_COLORS: Readonly<Record<string, string>> = {
  US: "#3b6ea5",
  UK: "#cc6b88",
  FR: "#6698db",
  DE: "#3a6b49",
  DD: "#527858",
  RU: "#4f7349",
  CN: "#c99b38",
  JP: "#d68470",
  IT: "#4c9a59",
  ES: "#d8b442",
  CA: "#c45454",
  BR: "#3a9e66",
  AU: "#4a9494",
  IN: "#d98236",
  MX: "#3a7d5e",
  ZA: "#4f9479",
  PL: "#b85c72",
  TR: "#a84646",
  SE: "#4d78b8",
  FI: "#6ea1c4",
  IE: "#4ba161",
  HU: "#6e8f58",
  RO: "#bfa143",
  BG: "#5c8c72",
  AT: "#758ca3",
  GR: "#4b91c4",
  NG: "#2e7d57",
  KR: "#5c7fc4",
  TW: "#479c8e",
  SA: "#398250",
  IR: "#3d827a",
  UKR: "#ccb03f",
  BLR: "#5e8f66",
  BAL: "#8a5a5a",
  YU: "#6b7eb5",
  CS: "#7f92b5",
  SCO: "#4a78b5",
  WAL: "#b84f5c",
  QC: "#4d75b0",
  AB: "#b86b42",
  RTX: "#b55a4a",
  RCA: "#c99242",
  NEN: "#4c7d6e",
  AR: "#6aa8d6",
  CL: "#a64c58",
  VE: "#9e7c3e",
  CU: "#5880a8",
  ET: "#6c8c52",
  JO: "#9e7858",
  TH: "#7d689c",
  AF: "#7a6f5a",
  KH: "#8c6352",
  LA: "#5a8272",
  MM: "#9e6b48",
  PA: "#548fa8",
  NI: "#5c8ca6",
  GT: "#64947a",
  YE: "#9e6454",
};

/** Muted Paradox-style palette for background nations without an explicit color. */
const BACKGROUND_PALETTE: readonly string[] = [
  "#5a7d6c",
  "#6e7f99",
  "#8c7b5c",
  "#7a6a8c",
  "#5e858c",
  "#966b66",
  "#758c5e",
  "#8c735a",
  "#64789c",
  "#8a6875",
  "#5c8279",
  "#948358",
  "#6c738f",
  "#7d6d5e",
  "#58788a",
  "#876c63",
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
 * Resolve a Paradox-style political fill color for any country or background
 * feature on the globe. Never returns dull flat grey for land.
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
  normal: "rgba(15, 23, 42, 0.55)",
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
      strokeWidth: isHovered ? 2.8 : 2.3,
      strokeDasharray: "5 2",
      isWarBorder: true,
      isPlayerHighlight: true,
    };
  }
  if (isAtWar) {
    return {
      stroke: GLOBE_BORDER_PALETTE.aiWar,
      strokeWidth: isHovered ? 2.3 : 1.8,
      strokeDasharray: "4 2",
      isWarBorder: true,
      isPlayerHighlight: false,
    };
  }
  if (isPlayer) {
    return {
      stroke: GLOBE_BORDER_PALETTE.playerPeace,
      strokeWidth: isHovered ? 2.4 : 1.85,
      isWarBorder: false,
      isPlayerHighlight: true,
    };
  }
  return {
    stroke: isHovered ? "#f8fafc" : GLOBE_BORDER_PALETTE.normal,
    strokeWidth: isHovered ? 1.4 : 0.55,
    isWarBorder: false,
    isPlayerHighlight: false,
  };
}
