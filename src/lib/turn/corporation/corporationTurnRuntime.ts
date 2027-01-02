import { substepMarkerWithCpu } from "@/lib/observability/phaseSubsteps";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { workerConfig } from "@/lib/config/worker";

export interface CorporationTurnResult {
  corporationsProcessed: number;
  sectorsProcessed: number;
  totalRevenueGenerated: number;
  totalIncomeGenerated: number;
  /**
   * Deterministic `"<phase>: <detail>"` warning strings for this turn (clearing book invariant breaches). The phase registry appends each exactly once to the turn warning channel, which the completed-turn health snapshot counts. Empty on clean turns.
   */
  turnWarnings: string[];
  /** CEO salary + shareholder dividends this turn, internal units (for LOC cap / scoring). */
  currencyIncomeInternalByCharacterId: Map<string, number>;
  /** Same income as credited to personal, per currency (for LOC repayment allocation). */
  currencyIncomeFaceByCharacterId: Map<string, Map<CurrencyCode, number>>;
  /** Cached national and state mechanical law levers for downstream turn phases. */
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
  lawLeversByState?: ReadonlyMap<string, Partial<LawLevers>>;
}

/**
 * Sub-step timer. Always records persisted phase sub-steps;
 * SIM_CORP_TIMING=1 also logs timings for profiling.
 */
export function createCorporationTurnTimer() {
  const enabled = workerConfig.simCorpTiming();
  const timings: Array<[string, number]> = [];
  let previous = enabled ? Date.now() : 0;
  const steps = substepMarkerWithCpu();

  return {
    mark(label: string): void {
      steps.mark(label);
      if (!enabled) return;
      const now = Date.now();
      timings.push([label, now - previous]);
      previous = now;
    },
    finish(turn?: number): void {
      if (!enabled) return;
      const total = timings.reduce((sum, [, milliseconds]) => sum + milliseconds, 0);
      console.log(`[corp-timing] turn=${turn ?? "?"} total=${total}ms ${JSON.stringify(timings)}`);
    },
  };
}
