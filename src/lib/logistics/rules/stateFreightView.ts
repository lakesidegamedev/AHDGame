import { bookPerTurn } from "@/lib/commodities/perTurnUnits";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";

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
  nationalSource?: "funded_book" | "modelled";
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

/** Use the same displayed balance on the state card and freight market. */
export function roundFreightBalance(supply: number, demand: number) {
  let factor = Math.max(supply, demand) < 10 ? 10 : 1;
  const gap = Math.abs(supply - demand);
  if (gap > SHORTAGE_EPSILON && Math.round(supply * factor) === Math.round(demand * factor)) {
    factor = 10 ** Math.ceil(-Math.log10(gap));
  }
  const displayedSupply = Math.round(supply * factor);
  const displayedDemand = Math.round(demand * factor);
  return {
    supply: displayedSupply / factor,
    demand: displayedDemand / factor,
    balance: (displayedSupply - displayedDemand) / factor,
  };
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
    observedLoad: dailyLoad / TURNS_PER_DAY,
    capacity: dailyCapacity / TURNS_PER_DAY,
    turn: input.turn,
  };
}

/** Build a per-turn funded freight state from 24-turn daily market figures. */
export function buildFundedFreightState(input: {
  stateSupplyDaily?: number | null;
  stateDemandDaily?: number | null;
  countryId: string;
  nationalSource?: "funded_book" | "modelled";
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
    ...(input.nationalSource ? { nationalSource: input.nationalSource } : {}),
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

  const {
    supply: stateSupply,
    demand: stateDemand,
    balance: stateBalance,
  } = roundFreightBalance(rawStateSupply, rawStateDemand);
  const {
    supply: countrySupply,
    demand: countryDemand,
    balance: countryBalance,
  } = roundFreightBalance(rawCountrySupply, rawCountryDemand);
  const stateTotal = rawStateSupply + rawStateDemand;
  const stateSupplyPct = stateTotal > 0 ? (rawStateSupply / stateTotal) * 100 : 50;

  let status: FundedFreightStatus;
  if (rawStateDemand > rawStateSupply + SHORTAGE_EPSILON) {
    status = "state_short";
  } else if (
    rawStateSupply > rawStateDemand + SHORTAGE_EPSILON &&
    rawCountryDemand > rawCountrySupply + SHORTAGE_EPSILON
  ) {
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
