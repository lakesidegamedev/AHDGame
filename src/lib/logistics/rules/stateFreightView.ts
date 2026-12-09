import { bookPerTurn } from "@/lib/commodities/perTurnUnits";

/**
 * Freight visibility snapshot for a sector detail view. All TEU figures are
 * per turn to match the commodity market pages.
 */
interface SourcingFreightState {
  mode?: "sourcing";
  observedLoad: number;
  capacity: number;
  turn: number | null;
}

export interface FundedFreightState {
  mode: "funded";
  turn: number | null;
  stateSupply: number;
  stateDemand: number;
  countryId: string;
  countrySupply: number;
  countryDemand: number;
}

export type SectorFreightState = SourcingFreightState | FundedFreightState;

type FundedFreightStatus = "state_short" | "national_short" | "covered" | "quiet";

interface FundedFreightSummary {
  status: FundedFreightStatus;
  stateSupply: number;
  stateDemand: number;
  stateBalance: number;
  stateSupplyPct: number;
  countrySupply: number;
  countryDemand: number;
  countryBalance: number;
}

const SHORTAGE_EPSILON = 0.005;

export function isFundedFreightState(
  state: SectorFreightState | null | undefined
): state is FundedFreightState {
  return state?.mode === "funded";
}

export function isSourcingFreightState(
  state: SectorFreightState | null | undefined
): state is SourcingFreightState {
  return state != null && state.mode !== "funded";
}

function nonNegative(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function roundDisplayPair(a: number, b: number): [number, number, number] {
  const digits = Math.max(a, b) < 10 ? 1 : 0;
  const factor = digits === 1 ? 10 : 1;
  const ra = Math.round(a * factor) / factor;
  const rb = Math.round(b * factor) / factor;
  const diff = Math.round((ra - rb) * factor) / factor;
  return [ra, rb, diff];
}

/** Build a per-turn legacy sourcing freight state from 24-turn daily figures. */
export function buildSourcingFreightState(input: {
  observedBulk?: number | null;
  observedSpecial?: number | null;
  stateSupplyDaily?: number | null;
  turn: number | null;
}): SourcingFreightState {
  const dailyLoad = nonNegative(input.observedBulk) + nonNegative(input.observedSpecial);
  const dailyCapacity = nonNegative(input.stateSupplyDaily);
  return {
    mode: "sourcing",
    observedLoad: bookPerTurn(dailyLoad),
    capacity: bookPerTurn(dailyCapacity),
    turn: input.turn,
  };
}

/** Build a per-turn funded freight state from 24-turn daily market figures. */
export function buildFundedFreightState(input: {
  stateSupplyDaily?: number | null;
  stateDemandDaily?: number | null;
  countryId: string;
  countrySupplyDaily?: number | null;
  countryDemandDaily?: number | null;
  turn: number | null;
}): FundedFreightState {
  return {
    mode: "funded",
    turn: input.turn,
    stateSupply: bookPerTurn(nonNegative(input.stateSupplyDaily)),
    stateDemand: bookPerTurn(nonNegative(input.stateDemandDaily)),
    countryId: input.countryId,
    countrySupply: bookPerTurn(nonNegative(input.countrySupplyDaily)),
    countryDemand: bookPerTurn(nonNegative(input.countryDemandDaily)),
  };
}

/**
 * Reconciled per-turn display figures and status for a funded freight state.
 * Displayed balances equal displayed supply minus displayed demand at the
 * rendered precision.
 */
export function summarizeFundedFreightState(state: FundedFreightState): FundedFreightSummary {
  const rawStateSupply = nonNegative(state.stateSupply);
  const rawStateDemand = nonNegative(state.stateDemand);
  const rawCountrySupply = nonNegative(state.countrySupply);
  const rawCountryDemand = nonNegative(state.countryDemand);

  const [stateSupply, stateDemand, stateBalance] = roundDisplayPair(rawStateSupply, rawStateDemand);
  const [countrySupply, countryDemand, countryBalance] = roundDisplayPair(
    rawCountrySupply,
    rawCountryDemand
  );
  const stateTotal = rawStateSupply + rawStateDemand;
  const stateSupplyPct = stateTotal > 0 ? (rawStateSupply / stateTotal) * 100 : 50;

  let status: FundedFreightStatus;
  if (rawStateDemand > rawStateSupply + SHORTAGE_EPSILON) {
    status = "state_short";
  } else if (rawCountryDemand > rawCountrySupply + SHORTAGE_EPSILON) {
    status = "national_short";
  } else if (rawStateSupply > 0 || rawStateDemand > 0) {
    status = "covered";
  } else {
    status = "quiet";
  }

  return {
    status,
    stateSupply,
    stateDemand,
    stateBalance,
    stateSupplyPct,
    countrySupply,
    countryDemand,
    countryBalance,
  };
}
