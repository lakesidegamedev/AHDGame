/**
 * Foreign investment sanctions rules.
 *
 * A corporation headquartered in country X may not open a new sector or plant
 * in host country Y while:
 *  - active comprehensive block embargoes restrict trade in both directions
 *    between X and Y, or
 *  - the 2027 world's Western sanctions lockout on Russia applies.
 *
 * Domestic investment (X === Y) is always outside these rules. Plain data in,
 * plain data out so the same rules run in API commands and offline hosts.
 */

export interface InvestmentSanctionLane {
  sourceCountry: string;
  targetCountry: string;
  commodity: string;
  direction: "export" | "import" | "both";
  mode: "block" | "cap";
  expiresTurn?: number | null;
}

export interface InvestmentSanctionInput {
  /** Corporation headquarters country. */
  ownerCountryId: string;
  /** Country of the state/sector where the new plant would operate. */
  hostCountryId: string;
  currentTurn: number;
  preset?: string | null;
  year?: number | null;
  /** Active and historical lanes involving the pair. */
  lanes: readonly InvestmentSanctionLane[];
  /** Explicit lift of the 2027 Western sanctions regime. */
  sanctionsLifted?: boolean;
}

export type InvestmentSanctionBlockReason = "bilateral_sanctions_embargo" | "russia_2027_lockout";

export type InvestmentSanctionVerdict =
  { allowed: true } | { allowed: false; reason: InvestmentSanctionBlockReason; message: string };

/** Western states participating in the 2027 sanctions regime against Russia. */
export const WESTERN_SANCTIONING_COUNTRIES_2027: ReadonlySet<string> = new Set([
  "US",
  "UK",
  "CA",
  "AU",
  "NZ",
  "JP",
  "KR",
  "DE",
  "FR",
  "IT",
  "ES",
  "NL",
  "BE",
  "PL",
  "SE",
  "FI",
  "DK",
  "NO",
  "IE",
  "AT",
  "CZ",
  "PT",
  "GR",
  "RO",
  "HU",
  "BG",
  "SK",
  "HR",
  "LT",
  "LV",
  "EE",
  "SI",
  "LU",
  "CY",
  "MT",
  "CH",
  "UA",
  "UKR",
]);

/** Alias kept for callers that refer to the bloc by its sanctions name. */
export const WESTERN_SANCTIONS_BLOC = WESTERN_SANCTIONING_COUNTRIES_2027;

const RUSSIA_LOCKOUT_TARGET = "RU";
const PRESET_2027 = "2027-default";

export interface InvestmentSanctionsEmbargoFact {
  sourceCountry: string;
  targetCountry: string;
  commodity: string;
  mode: string;
  expiresTurn?: number;
}

export interface LegacyInvestmentSanctionsInput {
  originCountryId: string;
  targetCountryId: string;
  currentTurn: number;
  currentYear?: number;
  preset?: string | null;
  pairEmbargoes: readonly InvestmentSanctionsEmbargoFact[];
}

export type InvestmentSanctionsReason = "bilateral_embargo" | "ru_2027_sanctions_lockout";

export type LegacyInvestmentSanctionsVerdict =
  | { blocked: false; reason: null; message: null }
  | { blocked: true; reason: InvestmentSanctionsReason; message: string };

function laneActive(lane: InvestmentSanctionLane, currentTurn: number): boolean {
  if (lane.expiresTurn === undefined || lane.expiresTurn === null) return true;
  return Number.isFinite(lane.expiresTurn) && lane.expiresTurn >= currentTurn;
}

function laneBlocks(lane: InvestmentSanctionLane, currentTurn: number): boolean {
  return lane.mode === "block" && lane.commodity === "all" && laneActive(lane, currentTurn);
}

/** True when an active comprehensive lane blocks the directed flow from -> to. */
function blocksDirectedFlow(
  lanes: readonly InvestmentSanctionLane[],
  fromCountry: string,
  toCountry: string,
  currentTurn: number
): boolean {
  for (const lane of lanes) {
    if (!laneBlocks(lane, currentTurn)) continue;
    if (
      lane.sourceCountry === fromCountry &&
      lane.targetCountry === toCountry &&
      lane.direction !== "import"
    ) {
      return true;
    }
    if (
      lane.sourceCountry === toCountry &&
      lane.targetCountry === fromCountry &&
      lane.direction !== "export"
    ) {
      return true;
    }
  }
  return false;
}

/** True when active comprehensive block embargoes cover both directions. */
export function hasComprehensiveBilateralBlock(
  lanes: readonly InvestmentSanctionLane[],
  countryA: string,
  countryB: string,
  currentTurn: number
): boolean {
  if (countryA === countryB) return false;
  return (
    blocksDirectedFlow(lanes, countryA, countryB, currentTurn) &&
    blocksDirectedFlow(lanes, countryB, countryA, currentTurn)
  );
}

function isSanctionLiftForPair(
  lanes: readonly InvestmentSanctionLane[],
  countryA: string,
  countryB: string,
  currentTurn: number
): boolean {
  return lanes.some((lane) => {
    if (lane.commodity !== "all" || lane.mode !== "block") return false;
    const samePair =
      (lane.sourceCountry === countryA && lane.targetCountry === countryB) ||
      (lane.sourceCountry === countryB && lane.targetCountry === countryA);
    if (!samePair) return false;
    return typeof lane.expiresTurn === "number" && lane.expiresTurn < currentTurn;
  });
}

/** True while the 2027 Western-to-Russia investment lockout is in force. */
export function isRussia2027InvestmentLockout(input: {
  ownerCountryId: string;
  hostCountryId: string;
  preset?: string | null;
  year?: number | null;
  sanctionsLifted?: boolean;
  lanes?: readonly InvestmentSanctionLane[];
  currentTurn?: number;
}): boolean {
  if (input.sanctionsLifted === true) return false;
  if (
    input.lanes &&
    typeof input.currentTurn === "number" &&
    isSanctionLiftForPair(input.lanes, input.ownerCountryId, input.hostCountryId, input.currentTurn)
  ) {
    return false;
  }
  if (input.hostCountryId !== RUSSIA_LOCKOUT_TARGET) return false;
  if (input.ownerCountryId === RUSSIA_LOCKOUT_TARGET) return false;
  if (!WESTERN_SANCTIONING_COUNTRIES_2027.has(input.ownerCountryId)) return false;
  if (input.preset === PRESET_2027) return true;
  if (input.preset == null && typeof input.year === "number" && input.year >= 2027) return true;
  return false;
}

export function investmentSanctionMessage(reason: InvestmentSanctionBlockReason): string {
  switch (reason) {
    case "bilateral_sanctions_embargo":
      return "Trade sanctions block this company from opening new operations in this country while bilateral trade is embargoed.";
    case "russia_2027_lockout":
      return "Western sanctions block new investment in Russia until the sanctions are lifted.";
  }
}

export function isComprehensiveEmbargoActive(
  embargo: InvestmentSanctionsEmbargoFact,
  currentTurn: number
): boolean {
  if (embargo.commodity !== "all" || embargo.mode !== "block") return false;
  return embargo.expiresTurn === undefined || embargo.expiresTurn >= currentTurn;
}

export function hasLiftedPairEmbargoTombstone(embargo: InvestmentSanctionsEmbargoFact): boolean {
  return embargo.commodity === "all" && embargo.mode === "block" && embargo.expiresTurn === -1;
}

export function investmentSanctionsMessage(
  originCountryId: string,
  targetCountryId: string,
  reason: InvestmentSanctionsReason
): string {
  if (reason === "ru_2027_sanctions_lockout") {
    return `Active 2027 sanctions block ${originCountryId}-based corporations from opening or expanding operations in ${targetCountryId}. Sanctions must be lifted before investing there.`;
  }
  return `Active comprehensive trade sanctions between ${originCountryId} and ${targetCountryId} block new foreign investment. Sanctions must be lifted before opening or expanding operations there.`;
}

function evaluateCoreInvestmentSanctions(
  input: InvestmentSanctionInput
): InvestmentSanctionVerdict {
  if (input.ownerCountryId === input.hostCountryId) return { allowed: true };
  if (
    hasComprehensiveBilateralBlock(
      input.lanes,
      input.ownerCountryId,
      input.hostCountryId,
      input.currentTurn
    )
  ) {
    return {
      allowed: false,
      reason: "bilateral_sanctions_embargo",
      message: investmentSanctionMessage("bilateral_sanctions_embargo"),
    };
  }
  if (isRussia2027InvestmentLockout(input)) {
    return {
      allowed: false,
      reason: "russia_2027_lockout",
      message: investmentSanctionMessage("russia_2027_lockout"),
    };
  }
  return { allowed: true };
}

function evaluateLegacyInvestmentSanctions(
  input: LegacyInvestmentSanctionsInput
): LegacyInvestmentSanctionsVerdict {
  const origin = input.originCountryId.toUpperCase();
  const target = input.targetCountryId.toUpperCase();
  if (!origin || !target || origin === target) {
    return { blocked: false, reason: null, message: null };
  }
  const lanes: InvestmentSanctionLane[] = input.pairEmbargoes.map((row) => ({
    sourceCountry: row.sourceCountry.toUpperCase(),
    targetCountry: row.targetCountry.toUpperCase(),
    commodity: row.commodity,
    direction: "both",
    mode: row.mode === "block" ? "block" : "cap",
    ...(row.expiresTurn === undefined ? {} : { expiresTurn: row.expiresTurn }),
  }));
  const relevantLanes = lanes.filter(
    (row) =>
      (row.sourceCountry === origin && row.targetCountry === target) ||
      (row.sourceCountry === target && row.targetCountry === origin)
  );
  const verdict = evaluateCoreInvestmentSanctions({
    ownerCountryId: origin,
    hostCountryId: target,
    currentTurn: input.currentTurn,
    preset: input.preset,
    year: input.currentYear,
    lanes: relevantLanes,
    sanctionsLifted: input.pairEmbargoes.some((row) => hasLiftedPairEmbargoTombstone(row)),
  });
  if (verdict.allowed) return { blocked: false, reason: null, message: null };
  const reason: InvestmentSanctionsReason =
    verdict.reason === "russia_2027_lockout" ? "ru_2027_sanctions_lockout" : "bilateral_embargo";
  return {
    blocked: true,
    reason,
    message: investmentSanctionsMessage(origin, target, reason),
  };
}

/** Evaluate whether a foreign-owned corporation may open a plant in a host country. */
export function evaluateInvestmentSanctions(
  input: InvestmentSanctionInput
): InvestmentSanctionVerdict;
export function evaluateInvestmentSanctions(
  input: LegacyInvestmentSanctionsInput
): LegacyInvestmentSanctionsVerdict;
export function evaluateInvestmentSanctions(
  input: InvestmentSanctionInput | LegacyInvestmentSanctionsInput
): InvestmentSanctionVerdict | LegacyInvestmentSanctionsVerdict {
  if ("originCountryId" in input) return evaluateLegacyInvestmentSanctions(input);
  return evaluateCoreInvestmentSanctions(input);
}
