import { plantLaborShare } from "@/lib/corporations/plantCosts/rules";
import { stagedLaborShare } from "@/lib/market/marketRecoveryStages";
import type { CorporateSector } from "@/lib/db/types";
import {
  accumulateAutomationIndex,
  accumulateWageIndex,
  clampWageLevel,
  computeSectorLaborCost,
  effectiveMinWageKaitz,
  effectiveUnionLawBias,
  getSectorLaborShare,
  makeAutomationIndexAccumulator,
  makeWageIndexAccumulator,
  minWageFloorMultiplier,
  type LabourContext,
  WAGE_LEVEL_MIN,
} from "@/lib/labour/laborCost";
import {
  STRIKE_EXPECTATION_GAP_THRESHOLD,
  STRIKE_MARGIN_PENALTY_PP,
  STRIKE_REVENUE_THROTTLE,
  lawAdjustedUnionizationThreshold,
  stepStrike,
  trendWorkerExpectation,
} from "@/lib/labour/strikes";
import {
  realWageIndex,
  trendUnionization,
  unionPremium,
  unionizationDriftTarget,
} from "@/lib/labour/unionization";
import {
  undergroundDensityAfterBanTurn,
  undergroundOutputFactor,
  undergroundSectorKey,
} from "@/lib/unions/undergroundEffects";
import { MAX_STRIKE_SOFTENING, servicesStrikeSoftening } from "@/lib/unions/unionServices";
import { displacedWorkers } from "@/lib/societyPressures/rules/automation";
import {
  accumulateLabourDemand,
  filledWorkers,
  glideStaffingFactor,
  relativeWageBid,
  staffingFactorFromTightness,
  type LabourDemandByState,
} from "@/lib/labour/labourMarket";
import { calculateWorkers } from "@/lib/constants/corporations";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import {
  resolveGigPayrollMult,
  resolvePayrollLeaveCostMult,
  resolveWorkweekLevers,
} from "./lawLeverLookups";
import type { SectorTurnEnv } from "./sectorTurnTypes";

export interface SectorLabourProductionEffects {
  strikeActive: boolean;
  outputFactor: number;
  strikeMarginModifier: number;
  /**
   * Pro rata share of desired headcount the sector's state can actually supply,
   * 0 to 1. Exactly 1 wherever the labour market is not oversubscribed.
   */
  staffingFactor: number;
}

const NEUTRAL_PRODUCTION_EFFECTS = Object.freeze({
  strikeActive: false,
  outputFactor: 1,
  strikeMarginModifier: 0,
  staffingFactor: 1,
});

/**
 * Resolve labour action effects once for every revenue path in sectorTurn.
 * The legacy revenue anchor and plants output are alternatives, so both consume
 * the same factor. Plants idle-upkeep also receives it only to classify action-
 * idled capacity as involuntary rather than owner-idled capacity.
 */
export function resolveSectorLabourProductionEffects(
  labour: LabourContext,
  sector: Pick<
    CorporateSector,
    "_id" | "sectorType" | "strikeStartedAtTurn" | "labourStaffingFactor" | "wageLevel"
  > & { stateId?: string },
  stateLabourTightness?: number,
  stateDemandWageIndex?: number,
  sectorCountryId?: string,
  sectorId = sector._id.toHexString()
): SectorLabourProductionEffects {
  const banned =
    sectorCountryId !== undefined && labour.unionsBannedByCountry?.has(sectorCountryId) === true;
  const unionsEnabled = labour.unionsEnabled === true;
  // Settlement takes effect before this turn's revenue is calculated. The
  // strike state machine clears persisted state later in the same sector pass,
  // but labor peace must also suppress the production hit immediately.
  const strikeActive =
    unionsEnabled &&
    sector.strikeStartedAtTurn != null &&
    labour.noStrikeProtectedSectorIds?.has(sectorId) !== true &&
    !banned;
  const rawIndustrialActionFactor = unionsEnabled
    ? labour.industrialActionOutputFactorBySectorId?.get(sectorId)
    : undefined;
  const rawPackageProductivity = labour.unionsEnabled
    ? labour.collectiveAgreementPackageProductivityMultiplierBySectorId?.get(sectorId)
    : undefined;
  const packageProductivityFactor =
    typeof rawPackageProductivity === "number" && Number.isFinite(rawPackageProductivity)
      ? Math.max(0.5, Math.min(1.5, rawPackageProductivity))
      : 1;
  const workweekProductivityFactor =
    labour.lawLeversByCountry || labour.lawLeversByState
      ? resolveWorkweekLevers(
          sectorCountryId ? labour.lawLeversByCountry?.get(sectorCountryId) : undefined,
          sector.stateId ? labour.lawLeversByState?.get(sector.stateId) : undefined
        ).productivityMult
      : 1;
  const priorStaffing = sector.labourStaffingFactor;
  if (
    !strikeActive &&
    (rawIndustrialActionFactor === undefined || rawIndustrialActionFactor === 1) &&
    packageProductivityFactor === 1 &&
    workweekProductivityFactor === 1 &&
    !(banned && labour.fullEnabled) &&
    (stateLabourTightness == null ||
      !Number.isFinite(stateLabourTightness) ||
      stateLabourTightness <= 1) &&
    (priorStaffing == null || !Number.isFinite(priorStaffing) || priorStaffing >= 1)
  )
    return NEUTRAL_PRODUCTION_EFFECTS;
  const industrialActionFactor =
    typeof rawIndustrialActionFactor === "number" && Number.isFinite(rawIndustrialActionFactor)
      ? Math.max(0, Math.min(1, rawIndustrialActionFactor))
      : 1;
  const strikeFactor = strikeActive ? 1 - STRIKE_REVENUE_THROTTLE : 1;
  const undergroundStrength =
    banned && labour.fullEnabled
      ? (labour.undergroundStrengthByCountrySector?.get(
          undergroundSectorKey(sectorCountryId, sector.sectorType)
        ) ?? 0)
      : 0;

  // Phase 2 labour rationing. A state's sectors cannot collectively staff more
  // people than the state has, so each fills the same pro rata share of what it
  // asked for and the capacity it could not staff does not produce.
  //
  // Folded into `outputFactor` rather than returned as a separate leg because
  // that factor is already threaded through every revenue and production path
  // in sectorTurn; a separate leg would have to be remembered at four call
  // sites and would be silently dropped at whichever one was missed. It is
  // exactly the same shape as the strike throttle sitting beside it: labour the
  // sector does not have does not make output.
  // Glided from last turn's value rather than snapped to target, so a state
  // that newly reads oversubscribed loses output over ten turns instead of one.
  // See LABOUR_STAFFING_MAX_TURN_MOVE for why this is not capacityHaircutFactor.
  const sectorWage = labour.wagesEnabled ? clampWageLevel(sector.wageLevel ?? 1) : 1;
  const stateWage = labour.wagesEnabled ? stateDemandWageIndex : 1;
  // Pay above the state's going rate fills openings faster, not only a larger share.
  const staffingFactor = glideStaffingFactor(
    staffingFactorFromTightness(stateLabourTightness, sectorWage, stateWage),
    sector.labourStaffingFactor,
    labour.wagesEnabled ? relativeWageBid(sectorWage, stateWage) : 1
  );

  return {
    strikeActive,
    outputFactor:
      strikeFactor *
      industrialActionFactor *
      packageProductivityFactor *
      workweekProductivityFactor *
      staffingFactor *
      undergroundOutputFactor(undergroundStrength),
    strikeMarginModifier: strikeActive ? STRIKE_MARGIN_PENALTY_PP : 0,
    staffingFactor,
  };
}

/**
 * Resolve a sector's headcount for the turn: what it WANTS at its current
 * revenue, and what its state's labour market lets it actually STAFF.
 *
 * Owns workforce-skill resolution because skill only exists here to size
 * headcount. Playable regions resolve skill from the political board
 * (`education.adultSkills`, 0-100 higher-better) when the state has no
 * metric-engine reading.
 *
 * Records DESIRED headcount into the per-state demand accumulator, never the
 * staffed figure: next turn's tightness sums that accumulator, so recording the
 * rationed result would drive the reading toward 1 and switch rationing back
 * off. Accumulation happens here, not in `resolveSectorLabourEconomics`, because
 * that function early-returns when `labour.wagesEnabled` is off.
 */
interface SectorHeadcountInput {
  revenue: number;
  stateId: string;
  rawWorkforceSkillByState: Map<string, number>;
  politicalBoard: Record<string, number> | undefined;
  staffingFactor: number;
  labourDemandByState: LabourDemandByState;
  labourDemandWageIndexByState?: Map<string, import("@/lib/labour/laborCost").WageIndexAccumulator>;
  wageLevel?: number;
  /**
   * Funded producer turn: the plant's own staffed headcount at its funded run.
   * It replaces the revenue-implied figure, so the labour market sees the
   * workers the plan actually employs rather than nameplate staffing.
   */
  fundedHeadcount?: { desiredWorkers: number; workers: number };
  /**
   * 2027 world: crew per unit relative to a conventional plant, below 1 for
   * automation methods. A funded headcount already carries it.
   */
  labourPerUnitFactor?: number;
  /** 2027 world: per-state workers automation no longer employs. */
  automationDisplacedByState?: Map<string, number>;
  /** Opt-in sliding labor scale multiplier (`<= 1`) bridging econ scale to real labor force. */
  econWorkerScale?: number;
}

export function sectorReferenceWorkers(
  args: Pick<
    SectorHeadcountInput,
    | "revenue"
    | "stateId"
    | "rawWorkforceSkillByState"
    | "politicalBoard"
    | "labourPerUnitFactor"
    | "econWorkerScale"
  >
): number {
  const rawSkill =
    args.rawWorkforceSkillByState.get(args.stateId) ??
    args.politicalBoard?.["education.adultSkills"] ??
    null;
  const factor = args.labourPerUnitFactor ?? 1;
  const econScaleFactor =
    typeof args.econWorkerScale === "number" &&
    Number.isFinite(args.econWorkerScale) &&
    args.econWorkerScale > 0 &&
    args.econWorkerScale < 1
      ? args.econWorkerScale
      : 1;
  const rawConventional = calculateWorkers(args.revenue, rawSkill);
  const conventionalWorkers =
    econScaleFactor < 1
      ? Math.max(1, Math.round(rawConventional * econScaleFactor))
      : rawConventional;
  // The method-adjusted crew, so a funded automated plant is compared like for like.
  return factor < 1 ? Math.max(1, Math.round(conventionalWorkers * factor)) : conventionalWorkers;
}

export function resolveSectorHeadcount(args: SectorHeadcountInput) {
  const referenceDesiredWorkers = sectorReferenceWorkers(args);
  const factor = args.labourPerUnitFactor ?? 1;
  const desiredWorkers = args.fundedHeadcount
    ? args.fundedHeadcount.desiredWorkers
    : referenceDesiredWorkers;
  accumulateLabourDemand(args.labourDemandByState, args.stateId, desiredWorkers);
  if (args.automationDisplacedByState) {
    accumulateLabourDemand(
      args.automationDisplacedByState,
      args.stateId,
      displacedWorkers(desiredWorkers, factor)
    );
  }
  if (args.labourDemandWageIndexByState) {
    let wageDemand = args.labourDemandWageIndexByState.get(args.stateId);
    if (!wageDemand) {
      wageDemand = makeWageIndexAccumulator();
      args.labourDemandWageIndexByState.set(args.stateId, wageDemand);
    }
    accumulateWageIndex(wageDemand, desiredWorkers, clampWageLevel(args.wageLevel ?? 1), 1);
  }
  return {
    desiredWorkers,
    referenceDesiredWorkers,
    workers: args.fundedHeadcount
      ? args.fundedHeadcount.workers
      : filledWorkers(desiredWorkers, args.staffingFactor),
  };
}

/**
 * Share of the crew-share payroll basis a funded plant actually employs.
 * A funded run can sit far below `plantCrewShare`; pricing payroll at the crew
 * share while dividing by the funded headcount inflated wages per worker (and
 * the labour cost the pension charge reads) by the ratio of the two. Capped at
 * 1 so a funded crew above the reference never raises the basis.
 */
export function fundedPayrollShare(args: {
  fundedDesiredWorkers: number;
  referenceDesiredWorkers: number;
}): number {
  if (!(args.referenceDesiredWorkers > 0)) return 1;
  return Math.max(0, Math.min(1, args.fundedDesiredWorkers / args.referenceDesiredWorkers));
}

export function createSectorPayrollRates(
  labour: LabourContext,
  currentTurn: number,
  currentYear?: number
) {
  const floors = new Map<string, Map<string, number>>();
  const shares = new Map<string, Map<string | undefined, number>>();
  const legacyShares = new Map<string, number>();
  return {
    floorFor(sectorType: string, countryId: string, stateId?: string) {
      const cacheKey = stateId ? `${countryId}:${stateId}` : countryId;
      let byType = floors.get(cacheKey);
      if (!byType) floors.set(cacheKey, (byType = new Map()));
      let floor = byType.get(sectorType);
      if (floor === undefined) {
        floor = minWageFloorMultiplier(
          sectorType,
          effectiveMinWageKaitz(
            labour.minWageRatioByCountry?.get(countryId),
            stateId ? labour.minWageRatioByState?.get(stateId) : undefined
          )
        );
        byType.set(sectorType, floor);
      }
      return floor;
    },
    shareFor(sector: CorporateSector, plants: boolean | undefined) {
      if (!plants) {
        let share = legacyShares.get(sector.sectorType);
        if (share === undefined) {
          share = getSectorLaborShare(sector.sectorType, currentYear);
          legacyShares.set(sector.sectorType, share);
        }
        return share;
      }
      if (sector.transitionFromStrategyId && sector.transitionStartTurn != null)
        return plantLaborShare({
          sectorType: sector.sectorType,
          strategyId: sector.strategyId,
          transitionFromStrategyId: sector.transitionFromStrategyId,
          transitionStartTurn: sector.transitionStartTurn,
          currentTurn,
          year: currentYear,
        });
      let byStrategy = shares.get(sector.sectorType);
      if (!byStrategy) shares.set(sector.sectorType, (byStrategy = new Map()));
      let share = byStrategy.get(sector.strategyId);
      if (share === undefined) {
        share = plantLaborShare({
          sectorType: sector.sectorType,
          strategyId: sector.strategyId,
          currentTurn,
          year: currentYear,
        });
        byStrategy.set(sector.strategyId, share);
      }
      return share;
    },
  };
}

export interface SectorLabourEconomicsInput {
  labour: LabourContext;
  payrollOnly?: boolean;
  payrollRates?: ReturnType<typeof createSectorPayrollRates>;
  sector: CorporateSector;
  sectorId?: string;
  sectorCountryId: string;
  currentTurn: number;
  currentYear?: number;
  hourlyRevenue: number;
  grossMaintenance: number;
  /** Explicit physical costs distinguish semiconductor fabs from service technology. */
  explicitPlantCostsEnabled?: boolean;
  /** Market recovery stage; stage 1 relieves four service payroll rates. */
  marketRecoveryStage?: number;
  computedWorkers: number;
  techLaborCostMultiplier: number;
  /** 2027 world: wage bill multiplier from the hiring subsidy; absent is 1. */
  employerWageCostMultiplier?: number;
  costOfLivingIndex?: number;
  unemploymentRate?: number;
  wageIndexByState: SectorTurnEnv["wageIndexByState"];
  automationIndexByState: SectorTurnEnv["automationIndexByState"];
  pendingStrikeEvents: SectorTurnEnv["pendingStrikeEvents"];
}

export interface SectorLabourEconomicsResult {
  maintenance: number;
  sectorLaborCost: number;
  /**
   * Pay for ONE worker in this sector, per real day, which is what union dues
   * and services are priced against (`annualWageFromDaily` in
   * `src/lib/unions/unionServices.ts`).
   *
   * `sectorLaborCost` is this sector's labour bill for one turn, so per-worker
   * per-turn is that over headcount, and a day is {@link TURNS_PER_DAY} turns.
   * Read back annually (`perTurn * TURNS_PER_YEAR`) it matches the labour bill's
   * own basis, so dues are a true share of pay. Undefined when the sector has
   * no workers, so it contributes no wage rather than Infinity.
   */
  wagePerWorker?: number;
  newUnionization?: number;
  newWorkerExpectationIndex?: number;
  newStrikeStartedAtTurn?: number | null;
  newStrikeCooldownUntilTurn?: number | null;
}

type SectorPayrollInput = Omit<
  SectorLabourEconomicsInput,
  "payrollOnly" | "costOfLivingIndex" | "unemploymentRate" | "pendingStrikeEvents"
>;

function sectorWageLevel(sector: CorporateSector, labour: LabourContext, sectorId: string) {
  // A negotiated floor applies only for the life of the agreement.
  return Math.max(
    clampWageLevel(sector.wageLevel ?? 1),
    labour.collectiveAgreementWageFloorBySectorId?.get(sectorId) ?? WAGE_LEVEL_MIN
  );
}

export function resolveSectorPayroll(
  input: SectorPayrollInput,
  wageLevel = sectorWageLevel(
    input.sector,
    input.labour,
    input.sectorId ?? input.sector._id.toHexString()
  ),
  unionsBanned = input.labour.unionsEnabled &&
    input.labour.unionsBannedByCountry?.has(input.sectorCountryId) === true
): SectorLabourEconomicsResult {
  const {
    payrollRates,
    marketRecoveryStage,
    labour,
    sector,
    sectorCountryId,
    currentTurn,
    currentYear,
    hourlyRevenue,
    grossMaintenance,
    explicitPlantCostsEnabled,
    computedWorkers,
    techLaborCostMultiplier,
    employerWageCostMultiplier = 1,
    wageIndexByState,
    automationIndexByState,
  } = input;
  if (!labour.wagesEnabled) return { maintenance: grossMaintenance, sectorLaborCost: 0 };

  const floorMultiplier =
    payrollRates?.floorFor(sector.sectorType, sectorCountryId, sector.stateId) ??
    minWageFloorMultiplier(
      sector.sectorType,
      effectiveMinWageKaitz(
        labour.minWageRatioByCountry?.get(sectorCountryId),
        labour.minWageRatioByState?.get(sector.stateId)
      )
    );
  const unionPremiumPercent =
    labour.unionsEnabled && !unionsBanned && sector.unionization
      ? unionPremium(sector.unionization)
      : 0;
  const packageLaborCostMultiplier =
    labour.unionsEnabled === true
      ? (labour.collectiveAgreementPackageLaborCostMultiplierBySectorId?.get(
          input.sectorId ?? sector._id.toHexString()
        ) ?? 1)
      : 1;
  const countryLevers = labour.lawLeversByCountry?.get(sectorCountryId);
  const stateLevers = labour.lawLeversByState?.get(sector.stateId);
  const workweekLaborCostMult =
    countryLevers || stateLevers
      ? resolveWorkweekLevers(countryLevers, stateLevers).laborCostMult
      : 1;
  const payrollLeaveCostMult =
    countryLevers || stateLevers ? resolvePayrollLeaveCostMult(countryLevers, stateLevers) : 1;
  const gigPayrollMult =
    countryLevers || stateLevers
      ? resolveGigPayrollMult(sector.sectorType, countryLevers, stateLevers)
      : 1;
  const wageMultiplier =
    wageLevel *
    floorMultiplier *
    techLaborCostMultiplier *
    employerWageCostMultiplier *
    packageLaborCostMultiplier *
    workweekLaborCostMult *
    payrollLeaveCostMult *
    gigPayrollMult *
    (1 + unionPremiumPercent / 100);

  let wageAccumulator = wageIndexByState.get(sector.stateId);
  if (!wageAccumulator) {
    wageAccumulator = makeWageIndexAccumulator();
    wageIndexByState.set(sector.stateId, wageAccumulator);
  }
  accumulateWageIndex(wageAccumulator, computedWorkers, wageLevel, floorMultiplier);

  let automationAccumulator = automationIndexByState.get(sector.stateId);
  if (!automationAccumulator) {
    automationAccumulator = makeAutomationIndexAccumulator();
    automationIndexByState.set(sector.stateId, automationAccumulator);
  }
  accumulateAutomationIndex(automationAccumulator, computedWorkers, techLaborCostMultiplier);

  const split = computeSectorLaborCost({
    hourlyRevenue,
    grossMaintenance,
    // Explicit plants distinguish production methods; legacy modes keep the lane share.
    laborShare0: stagedLaborShare(
      sector.sectorType,
      payrollRates?.shareFor(sector, explicitPlantCostsEnabled) ??
        (explicitPlantCostsEnabled
          ? plantLaborShare({
              sectorType: sector.sectorType,
              strategyId: sector.strategyId,
              transitionFromStrategyId: sector.transitionFromStrategyId,
              transitionStartTurn: sector.transitionStartTurn,
              currentTurn,
              year: currentYear,
            })
          : getSectorLaborShare(sector.sectorType, currentYear)),
      marketRecoveryStage
    ),
    wageMultiplier,
  });
  return {
    maintenance: split.maintenance,
    sectorLaborCost: split.laborCost,
    // Per-worker daily pay, the basis union dues and services are priced
    // against. See the field docs on SectorLabourEconomicsResult.
    // Taken before the hiring-subsidy multiplier: the subsidy lowers what the
    // employer pays, not what the worker earns.
    wagePerWorker:
      computedWorkers > 0 && Number.isFinite(split.laborCost) && employerWageCostMultiplier > 0
        ? (split.laborCost / employerWageCostMultiplier / computedWorkers) * TURNS_PER_DAY
        : undefined,
  };
}

/** Resolve wages and the next union and strike state. */
export function resolveSectorLabourEconomics(
  input: SectorLabourEconomicsInput
): SectorLabourEconomicsResult {
  const {
    payrollOnly,
    labour,
    sector,
    sectorId = sector._id.toHexString(),
    sectorCountryId,
    currentTurn,
    costOfLivingIndex,
    unemploymentRate,
    pendingStrikeEvents,
  } = input;
  const wagesEnabled = labour.wagesEnabled;
  if (!wagesEnabled) return { maintenance: input.grossMaintenance, sectorLaborCost: 0 };
  const wageLevel = sectorWageLevel(sector, labour, sectorId);
  const unionsEnabled = labour.unionsEnabled;
  const fullEnabled = labour.fullEnabled;
  const unionsBanned = unionsEnabled && labour.unionsBannedByCountry?.has(sectorCountryId) === true;
  const result = resolveSectorPayroll(input, wageLevel, unionsBanned);
  if (payrollOnly || !unionsEnabled) return result;

  const undergroundStrength =
    unionsBanned && fullEnabled
      ? (labour.undergroundStrengthByCountrySector?.get(
          undergroundSectorKey(sectorCountryId, sector.sectorType)
        ) ?? 0)
      : 0;
  const federalBias = fullEnabled ? labour.unionLawBiasByCountry?.get(sectorCountryId) : undefined;
  const stateBias = fullEnabled ? labour.unionLawBiasByState?.get(sector.stateId) : undefined;
  const unionLawBias =
    federalBias !== undefined || stateBias !== undefined
      ? effectiveUnionLawBias(federalBias, stateBias)
      : undefined;
  const effectiveKaitz = effectiveMinWageKaitz(
    labour.minWageRatioByCountry?.get(sectorCountryId),
    labour.minWageRatioByState?.get(sector.stateId)
  );
  // Resolve the union via the sector's own `representingUnionId`, never by
  // (countryId, sectorType): rival unions can share an industry, and a sector
  // without an id must not inherit another union's approval.
  const representingUnion =
    fullEnabled && sector.representingUnionId
      ? labour.unionsById?.get(sector.representingUnionId.toString())
      : undefined;
  let newUnionization = unionsBanned
    ? undergroundDensityAfterBanTurn(sector.unionization ?? 0, undergroundStrength)
    : trendUnionization(
        sector.unionization ?? 0,
        unionizationDriftTarget({
          wageLevel,
          costOfLivingIndex,
          unemploymentRate,
          minWageKaitzRatio: effectiveKaitz > 0 ? effectiveKaitz : undefined,
          unionLawBias,
          representingUnionApproval: representingUnion?.approval,
        })
      );
  const realWage = realWageIndex(wageLevel, costOfLivingIndex);
  const newWorkerExpectationIndex = trendWorkerExpectation(sector.workerExpectationIndex, realWage);
  const unionizationThreshold = lawAdjustedUnionizationThreshold(unionLawBias);
  if (
    (sector.unionization ?? 0) === 0 &&
    !sector.transitionFromStrategyId &&
    sector.strikeStartedAtTurn == null &&
    (unionsBanned || newUnionization <= unionizationThreshold)
  ) {
    result.newUnionization = newUnionization;
    result.newWorkerExpectationIndex = newWorkerExpectationIndex;
    result.newStrikeStartedAtTurn = null;
    result.newStrikeCooldownUntilTurn = sector.strikeCooldownUntilTurn ?? null;
    return result;
  }
  // Union dues v1: service programmes damp the strike trigger's gap for
  // sectors the running union represents. Active collective agreement package
  // morale folds into the same lever: positive morale softens strike risk
  // (up to MAX_STRIKE_SOFTENING), while negative morale erodes softening first
  // and then lowers the expectation-gap trigger threshold symmetrically.
  const baseStrikeSoftening = representingUnion
    ? servicesStrikeSoftening(representingUnion.activeServices)
    : 0;
  const rawPackageMorale = labour.collectiveAgreementPackageMoraleDeltaBySectorId?.get(sectorId);
  const moraleSofteningDelta =
    typeof rawPackageMorale === "number" && Number.isFinite(rawPackageMorale)
      ? Math.max(-0.15, Math.min(0.15, rawPackageMorale * 0.01))
      : 0;
  const combinedSoftening = baseStrikeSoftening + moraleSofteningDelta;
  const strikeSoftening = Math.max(0, Math.min(MAX_STRIKE_SOFTENING, combinedSoftening));
  const expectationGapThreshold =
    combinedSoftening < 0
      ? STRIKE_EXPECTATION_GAP_THRESHOLD / (1 + Math.abs(combinedSoftening))
      : undefined;
  const strikeStep = stepStrike({
    unionization: newUnionization,
    realWage,
    workerExpectation: newWorkerExpectationIndex,
    turn: currentTurn,
    prior: {
      strikeStartedAtTurn: sector.strikeStartedAtTurn ?? null,
      strikeCooldownUntilTurn: sector.strikeCooldownUntilTurn ?? null,
    },
    ...(unionLawBias !== undefined && {
      unionizationThreshold,
    }),
    ...(expectationGapThreshold !== undefined && {
      expectationGapThreshold,
    }),
    unionsBanned,
    noStrikeProtected: labour.noStrikeProtectedSectorIds?.has(sectorId) === true,
    strikeSoftening,
  });
  if (strikeStep.unionizationBump > 0) {
    newUnionization = Math.min(100, newUnionization + strikeStep.unionizationBump);
  }
  if (strikeStep.event) {
    pendingStrikeEvents.push({
      sectorId: sectorId,
      sectorType: sector.sectorType,
      countryId: sectorCountryId,
      event: strikeStep.event,
    });
  }

  result.newUnionization = newUnionization;
  result.newWorkerExpectationIndex = newWorkerExpectationIndex;
  result.newStrikeStartedAtTurn = strikeStep.next.strikeStartedAtTurn;
  result.newStrikeCooldownUntilTurn = strikeStep.next.strikeCooldownUntilTurn;
  return result;
}
