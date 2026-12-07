import { demandThrottleFactor } from "./demandThrottle";
import { computeSectorOutputUnits } from "../sectorOutputUnits";

export interface FundedSingleOutputProductionInput {
  nameplateUnits: number;
  productionFactor: number;
  fullPolicyNameplateUnits: number;
  involuntaryProductionFactor: number;
  priorSoldUnits: number | null | undefined;
  priorProducedUnits: number | null | undefined;
  guaranteedDemandUnits: number | null | undefined;
  lossRunShare: number | null | undefined;
}

/** A funded single-output sector has no priced clearing or market headroom. */
export function fundedSingleOutputProduction(input: FundedSingleOutputProductionInput) {
  const plannedUnits = input.nameplateUnits * input.productionFactor;
  const actualThrottle = demandThrottleFactor(
    plannedUnits,
    input.priorSoldUnits,
    input.priorProducedUnits,
    input.guaranteedDemandUnits,
    0,
    input.lossRunShare
  );
  const actual = computeSectorOutputUnits({
    nameplateUnits: input.nameplateUnits,
    productionFactor: input.productionFactor * actualThrottle,
    soldFraction: null,
  });
  const involuntaryUnits = Math.max(
    0,
    input.fullPolicyNameplateUnits * input.involuntaryProductionFactor
  );
  const contractThrottle = demandThrottleFactor(
    involuntaryUnits,
    input.priorSoldUnits,
    input.priorProducedUnits,
    input.guaranteedDemandUnits,
    0
  );
  return {
    ...actual,
    contractAchievableUnits: involuntaryUnits * contractThrottle,
    demandThrottleFactor: actualThrottle,
  };
}
