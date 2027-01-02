import type { EuroPolicyIndicators } from "@/lib/currency/euro/rules";
import type { Db, ObjectId, UpdateFilter, UpdateOneModel } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CentralBank, RateChangeRecord } from "@/lib/db/types/centralBank";
import { SYSTEM_RATE_ACTOR } from "@/lib/centralBank/rateHistory";

import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { isCommandEconomy } from "@/lib/economy/rules/commandEconomy";
import { getEraMonetaryBaseline } from "@/lib/constants/monetaryEra";
import { getInflationTarget } from "@/lib/budget/inflation";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import {
  NPP_CHAIR_STEP_FRACTION,
  NPP_CHAIR_TARGET_GROWTH,
  maxCutDeltaFor,
  maxHikeDeltaFor,
  PRIME_RATE_CEILING,
  GOVERNMENT_RATE_IDLE_TURNS,
  RATE_CHANGE_COOLDOWN_TURNS,
  rateChangeCooldownFor,
  RATE_HISTORY_MAX,
  RATE_CHANGES_PER_TERM,
  FOMC_TERM_TURNS,
  snapToPrimeRateGrid,
} from "@/lib/db/types/centralBank";
import { chairAlignmentPolicy, type ChairAlignment } from "@/lib/centralBank/chairAlignment";
import {
  computeNppChairActivityTarget,
  computeNppChairRateTarget,
} from "@/lib/nppAutonomy/rules/chairRateTarget";
import { resolveEffectiveInflationSignal } from "@/lib/nppAutonomy/rules/chairToolkit";
import { resolveEffectiveInflationTarget } from "@/lib/centralBank/rules/policyTarget";
import { nationalOutputGap } from "@/lib/metricEngine/outputTrend";

export { computeNppChairRateTarget } from "@/lib/nppAutonomy/rules/chairRateTarget";
import { isBankGovernmentControlled } from "@/lib/centralBank/governance";
import type { ExchangeRate, InterventionPolicy } from "@/lib/db/types/exchangeRate";
import {
  INITIAL_RATES,
  INTERVENTION_POLICY_COOLDOWN_TURNS,
  RATE_CEILING_MULTIPLIER,
  RATE_FLOOR_MULTIPLIER,
} from "@/lib/constants/currencies";
import {
  defenceAction,
  defenceBand,
  type DefenceAction,
} from "@/lib/nppAutonomy/v6/rules/currencyDefence";
import { NPP_ENGINE_6_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import {
  nppAutonomyAtLeast,
  nppAutonomyLevelAtLeast,
  type NppAutonomyLevel,
} from "@/lib/nppAutonomy/featureFlag";
import {
  FX_LOOKBACK_TURNS,
  fxDepreciation,
  fxRateAdjustment,
} from "@/lib/nppAutonomy/v6/rules/fxRateResponse";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { statesCollection } from "@/lib/db/repositories/states";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";

import type { FederalBudget } from "@/lib/db/types/federalBudget";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";

export interface NppChairTurnInputs {
  budget: Pick<FederalBudget, "economicFactors" | "lawLevers"> | undefined;
  nationalMetrics: Pick<StateMetrics, "economic"> | null | undefined;
  regions: Parameters<typeof nationalOutputGap>[0];
  exchangeRate:
    | Pick<
        ExchangeRate,
        "rate" | "baseRate" | "hardPeg" | "fxRegime" | "interventionPolicy" | "rateHistory"
      >
    | undefined;
  autonomyLevel: NppAutonomyLevel;
  chairName: string | undefined;
  /** True when adaptive consumer expectations are active in gameConfig. */
  consumerExpectationsEnabled?: boolean;
  /** True when an unseated background/non-committee bank is delegated to autonomous policy. */
  allowAutonomousUnseated?: boolean;
  enforceFomcRateBudget?: boolean;
  /** Legislated central-bank mandate inflation weight multiplier (neutral 1). */
  cbInflationWeightMult?: number;
  bankUpdates: UpdateOneModel<CentralBank>[];
  exchangeRateUpdates: UpdateOneModel<ExchangeRate>[];
}

/**
 * Bounded step toward the target: 0.5x the gap under ordinary conditions (rising
 * to 0.75x for crisis hikes >= 12 pp over target or severe crisis cuts >= 6 pp cap),
 * clamped to the tiered hike/cut caps and [0, PRIME_RATE_CEILING].
 */
export function computeNppChairRateStep(params: {
  currentRate: number;
  targetRate: number;
  alignment?: ChairAlignment | null;
  inflationGap?: number;
  neutralRate?: number;
}): number {
  const policy = chairAlignmentPolicy(params.alignment);
  const desired = params.targetRate - params.currentRate;
  const hikeCap = maxHikeDeltaFor(params.inflationGap);
  const cutCap = maxCutDeltaFor(params.inflationGap, params.currentRate, params.neutralRate);
  const crisisHike =
    desired > 0 &&
    typeof params.inflationGap === "number" &&
    Number.isFinite(params.inflationGap) &&
    params.inflationGap >= 12;
  const crisisCut = desired < 0 && cutCap >= 6;
  const stepFraction = crisisHike || crisisCut ? 0.75 : NPP_CHAIR_STEP_FRACTION;
  let step = stepFraction * desired;
  step *= step >= 0 ? policy.hikeStepMult : policy.cutStepMult;
  const headroom = Math.max(0, PRIME_RATE_CEILING - params.currentRate);
  const floorRoom = Math.max(0, params.currentRate);
  return Math.max(-Math.min(cutCap, floorRoom), Math.min(hikeCap, headroom, step));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Per-turn autonomous rate setting for chairMode === "npp" banks. Reads the same
 * inflation/gdp sources as computeScrutinyDelta (federalBudget.economicFactors.inflationRate
 * and stateMetrics.economic.gdpGrowth.value, keyed by getNationalBudgetId / getNationalDocId),
 * computes a Taylor-rule target, and moves primeRate toward it by a bounded step, respecting
 * the existing 6-turn cooldown and lastRateChangeTurn tracking. No-op when within cooldown,
 * when the step is ~0, or when the bank is not governed by an NPP technocrat chair. When the
 * rate belongs to the government, it only acts on standing advice after the government has
 * left the rate alone for GOVERNMENT_RATE_IDLE_TURNS (see `isStandingAdviceDue`).
 *
 * No chairInfamy character debit — the NPP has no character to penalize.
 */
export async function processNppChairAutoRate(
  db: Db,
  bank: Pick<
    CentralBank,
    | "_id"
    | "chairMode"
    | "chairCharacterId"
    | "primeRate"
    | "lastRateChangeTurn"
    | "lastStandingAdviceTurn"
    | "rateChangesThisTerm"
    | "fomcTermStartedAtTurn"
    | "chairTermExpiresAtTurn"
    | "chairAlignment"
    | "governmentControlled"
    | "chairNppId"
    | "targetInflationOverride"
  >,
  countryId: CountryId,
  currentTurn: number,
  currentYear: number | null | undefined,
  commandEconomyEnabled: boolean | undefined,
  startingYear: number | undefined,
  commonIndicators?: EuroPolicyIndicators,
  inputs?: NppChairTurnInputs
): Promise<number | undefined> {
  const isAutonomous =
    bank.chairMode === "npp" ||
    (inputs?.allowAutonomousUnseated === true &&
      bank.chairMode == null &&
      bank.chairCharacterId == null);
  if (!isAutonomous) return undefined;
  const governmentControlled = isBankGovernmentControlled(bank, countryId, startingYear);
  if (isCommandEconomy(countryId, currentYear, commandEconomyEnabled)) return undefined;
  const enforceTermBudget = !governmentControlled && inputs?.enforceFomcRateBudget === true;
  const termStart = bank.fomcTermStartedAtTurn;
  const termRolled = typeof termStart === "number" && currentTurn - termStart >= FOMC_TERM_TURNS;
  const movesUsed = termRolled ? 0 : (bank.rateChangesThisTerm ?? 0);
  if (
    enforceTermBudget &&
    (movesUsed >= RATE_CHANGES_PER_TERM ||
      (typeof bank.chairTermExpiresAtTurn === "number" &&
        currentTurn >= bank.chairTermExpiresAtTurn))
  )
    return undefined;

  const baseTargetInflation =
    commonIndicators?.targetInflation ?? getInflationTarget(countryId, currentYear);
  const targetInflation = resolveEffectiveInflationTarget(
    baseTargetInflation,
    bank.targetInflationOverride
  );

  const budgetId = getNationalBudgetId(countryId);
  const budget = commonIndicators
    ? null
    : inputs
      ? inputs.budget
      : await federalBudgetCollection(db).findOne({ _id: budgetId });
  const inflationRate =
    commonIndicators?.inflationRate ??
    finiteOr(budget?.economicFactors?.inflationRate, targetInflation);
  const expectedInflation =
    !commonIndicators &&
    inputs?.consumerExpectationsEnabled === true &&
    typeof budget?.economicFactors?.expectedInflation === "number" &&
    Number.isFinite(budget.economicFactors.expectedInflation)
      ? budget.economicFactors.expectedInflation
      : undefined;
  const effectiveInflation = resolveEffectiveInflationSignal(
    inflationRate,
    targetInflation,
    expectedInflation
  );
  const inflationGap = effectiveInflation - targetInflation;
  const neutralRate =
    commonIndicators?.neutralRate ??
    getEraMonetaryBaseline(countryId, currentYear)?.neutralPrimeRate ??
    COUNTRY_CONFIGS[countryId].centralBank.defaultPrimeRate;

  const lastChange = bank.lastRateChangeTurn;
  if (governmentControlled) {
    if (!isStandingAdviceDue(bank, currentTurn, inflationGap, neutralRate)) return undefined;
  } else if (
    typeof lastChange === "number" &&
    currentTurn - lastChange < rateChangeCooldownFor(inflationGap, bank.primeRate, neutralRate)
  ) {
    return undefined;
  }

  const nationalDocId = getNationalDocId(countryId);
  const nationalMetrics =
    !commonIndicators && nationalDocId
      ? inputs
        ? inputs.nationalMetrics
        : await macroMetricsCollection(db).findOne({ _id: nationalDocId })
      : null;
  const gdpGrowth =
    commonIndicators?.gdpGrowth ??
    finiteOr(nationalMetrics?.economic?.gdpGrowth?.value, NPP_CHAIR_TARGET_GROWTH);

  let activityNote = `growth ${gdpGrowth.toFixed(1)}%`;
  const cbInflationWeightMult =
    inputs?.cbInflationWeightMult ?? lawLever(budget?.lawLevers, "cbInflationWeightMult");
  let taylorTarget: number;
  if (commonIndicators) {
    taylorTarget = computeNppChairRateTarget({
      neutralRate,
      inflationRate,
      expectedInflation,
      targetInflation,
      gdpGrowth,
      alignment: bank.chairAlignment,
      cbInflationWeightMult,
    });
  } else {
    const regions =
      inputs?.regions ??
      (await statesCollection(db)
        .find(
          { countryId },
          { projection: { gdp: 1, outputGap: 1, outputTrendGrowth: 1, realOutputStartTurn: 1 } }
        )
        .toArray());
    const measuredGap = nationalOutputGap(regions, currentTurn);
    const outputGap = measuredGap ? measuredGap.gap * measuredGap.weight : null;
    const unemploymentRate = finiteOr(
      nationalMetrics?.economic?.unemploymentRate?.value,
      Number.NaN
    );
    taylorTarget = computeNppChairActivityTarget({
      neutralRate,
      inflationRate: effectiveInflation,
      targetInflation,
      activity: { outputGap, unemploymentRate },
      alignment: bank.chairAlignment,
      cbInflationWeightMult,
    });
    activityNote = `${outputGap != null ? `output gap ${outputGap.toFixed(1)}%, ` : ""}${
      Number.isFinite(unemploymentRate)
        ? `unemployment ${unemploymentRate.toFixed(1)}%`
        : "unemployment n/a"
    }`;
  }
  // Engine 6.6 (v6): a floating national currency's move over the lookback
  // shifts the target (v6/rules/fxRateResponse.ts). A shared common policy,
  // a peg or an admin hard peg has no national exchange rate to answer.
  let fxShift = 0;
  let fxMove: number | null = null;
  if (
    !commonIndicators &&
    (inputs
      ? nppAutonomyLevelAtLeast(inputs.autonomyLevel, NPP_ENGINE_6_LEVEL)
      : await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_6_LEVEL))
  ) {
    const fx = inputs
      ? inputs.exchangeRate
      : await exchangeRatesCollection(db).findOne(
          { _id: countryId },
          {
            projection: {
              rate: 1,
              hardPeg: 1,
              fxRegime: 1,
              rateHistory: { $slice: -(FX_LOOKBACK_TURNS * 2) },
            },
          }
        );
    const floating = fx && fx.hardPeg == null && (fx.fxRegime ?? "float") === "float";
    if (floating) {
      fxMove = fxDepreciation(fx.rateHistory, fx.rate, currentTurn);
      fxShift = fxRateAdjustment(fxMove);
    }
  }
  const targetRate = taylorTarget + fxShift;
  const step = computeNppChairRateStep({
    currentRate: bank.primeRate,
    targetRate,
    alignment: bank.chairAlignment,
    inflationGap,
    neutralRate,
  });
  if (Math.abs(step) <= 1e-9) return undefined;

  const newRate = snapToPrimeRateGrid(bank.primeRate + step);
  if (newRate === bank.primeRate) return undefined;

  // Record the move in the published history. The autonomous chair used to set
  // the rate and write nothing, so the bank's rate history showed only the last
  // human change however long ago it was — the pre-1997 Bank of England had
  // moved to 0.25% with a completely empty ledger, and there was no way to see
  // who had moved the rate or when. The committee path already records its own
  // automated moves this way (`resolveMeetingInto`); the single chair now does
  // too. `$push` with `$slice` avoids having to read the array back.
  const now = new Date();
  const chairName = inputs
    ? inputs.chairName
    : bank.chairNppId
      ? ((
          await nppsCollection<{ _id: ObjectId; name?: string }>(db).findOne(
            { _id: bank.chairNppId },
            { projection: { name: 1 } }
          )
        )?.name ?? null)
      : null;
  const fxNote =
    fxShift !== 0 && fxMove != null
      ? `, currency ${fxMove > 0 ? "down" : "up"} ${Math.abs(fxMove * 100).toFixed(0)}% over ${FX_LOOKBACK_TURNS} turns (${fxShift > 0 ? "+" : ""}${fxShift.toFixed(2)} pts)`
      : "";
  const taylor = `Taylor rule: inflation ${inflationRate.toFixed(1)}%, ${activityNote}, neutral ${neutralRate.toFixed(2)}%${fxNote}`;
  const record: RateChangeRecord = governmentControlled
    ? {
        previousRate: bank.primeRate,
        newRate,
        changedBy: SYSTEM_RATE_ACTOR,
        changedByName: "Treasury, on the bank's standing advice",
        changedAt: now,
        reason: `No government rate decision for ${GOVERNMENT_RATE_IDLE_TURNS}+ turns. ${taylor}`,
      }
    : {
        previousRate: bank.primeRate,
        newRate,
        changedBy: bank.chairNppId ?? SYSTEM_RATE_ACTOR,
        changedByName: chairName ? `${chairName} (autonomous chair)` : "Autonomous chair",
        changedAt: now,
        reason: taylor,
      };

  const unchangedBank: Record<string, unknown> = {
    _id: bank._id,
    chairMode: bank.chairMode ?? null,
    chairNppId: bank.chairNppId ?? null,
    governmentControlled: bank.governmentControlled ?? null,
    primeRate: bank.primeRate,
    lastRateChangeTurn: bank.lastRateChangeTurn ?? null,
    lastStandingAdviceTurn: bank.lastStandingAdviceTurn ?? null,
  };
  if (enforceTermBudget) {
    unchangedBank.rateChangesThisTerm = bank.rateChangesThisTerm ?? null;
    unchangedBank.fomcTermStartedAtTurn = termStart ?? null;
    unchangedBank.chairTermExpiresAtTurn = bank.chairTermExpiresAtTurn ?? null;
  }
  const update: UpdateFilter<CentralBank> = {
    $set: governmentControlled
      ? { primeRate: newRate, lastStandingAdviceTurn: currentTurn, updatedAt: now }
      : {
          primeRate: newRate,
          lastRateChangeTurn: currentTurn,
          updatedAt: now,
          ...(enforceTermBudget && {
            rateChangesThisTerm: movesUsed + 1,
            ...(termRolled || termStart == null ? { fomcTermStartedAtTurn: currentTurn } : {}),
          }),
        },
    $push: { rateHistory: { $each: [record], $slice: -RATE_HISTORY_MAX } },
  };
  if (inputs) inputs.bankUpdates.push({ filter: unchangedBank, update });
  else await centralBanksCollection(db).updateOne(unchangedBank, update);
  return newRate;
}

/**
 * Whether the Treasury should act on the bank's standing advice this turn: the
 * government has not set the rate for `GOVERNMENT_RATE_IDLE_TURNS` (counted
 * from world start when it never has), and the last advice move is at least the
 * active cooldown old.
 */
export function isStandingAdviceDue(
  bank: Pick<CentralBank, "lastRateChangeTurn" | "lastStandingAdviceTurn"> &
    Partial<Pick<CentralBank, "primeRate">>,
  currentTurn: number,
  inflationGap?: number,
  neutralRate?: number
): boolean {
  const lastGovernmentMove =
    typeof bank.lastRateChangeTurn === "number" ? bank.lastRateChangeTurn : 0;
  if (currentTurn - lastGovernmentMove < GOVERNMENT_RATE_IDLE_TURNS) return false;
  const lastAdvice = bank.lastStandingAdviceTurn;
  if (typeof lastAdvice === "number" && lastAdvice > lastGovernmentMove) {
    const cooldown =
      inflationGap !== undefined
        ? rateChangeCooldownFor(inflationGap, bank.primeRate, neutralRate)
        : RATE_CHANGE_COOLDOWN_TURNS;
    return currentTurn - lastAdvice >= cooldown;
  }
  return true;
}

/**
 * Engine 6.13 (v6): an autonomous chair's currency defence band. Runs every
 * chair turn alongside the rate setter (not gated on the rate cooldown) and
 * sets or releases a reserve-backed intervention band per
 * `v6/rules/currencyDefence.ts`. Never touches a band someone else set, a
 * government-held rate, a pegged currency, or a common monetary policy.
 */
export async function processNppCurrencyDefence(
  db: Db,
  bank: Pick<CentralBank, "_id" | "chairMode" | "chairNppId" | "governmentControlled">,
  countryId: CountryId,
  currentTurn: number,
  startingYear: number | undefined,
  commonIndicators?: EuroPolicyIndicators,
  inputs?: NppChairTurnInputs
): Promise<DefenceAction> {
  if (bank.chairMode !== "npp" || commonIndicators || !bank.chairNppId) return "none";
  if (isBankGovernmentControlled(bank, countryId, startingYear)) return "none";
  const enabled = inputs
    ? nppAutonomyLevelAtLeast(inputs.autonomyLevel, NPP_ENGINE_6_LEVEL)
    : await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_6_LEVEL);
  if (!enabled) return "none";

  const writeBand = async (
    filter: UpdateOneModel<ExchangeRate>["filter"],
    policy: InterventionPolicy | null
  ) => {
    const update = { $set: { interventionPolicy: policy, updatedAt: new Date() } };
    if (inputs) inputs.exchangeRateUpdates.push({ filter, update });
    else await exchangeRatesCollection(db).updateOne(filter, update);
  };

  const fx = inputs
    ? inputs.exchangeRate
    : await exchangeRatesCollection(db).findOne(
        { _id: countryId },
        {
          projection: {
            rate: 1,
            baseRate: 1,
            hardPeg: 1,
            fxRegime: 1,
            interventionPolicy: 1,
            rateHistory: { $slice: -(FX_LOOKBACK_TURNS * 2) },
          },
        }
      );
  if (!fx || fx.hardPeg != null || (fx.fxRegime ?? "float") !== "float") return "none";

  const band = fx.interventionPolicy ?? null;
  const action = defenceAction({
    depreciation: fxDepreciation(fx.rateHistory, fx.rate, currentTurn),
    hasBand: !!band,
    ownBand: !!band && band.setByCharacterId?.toString() === bank.chairNppId.toString(),
    turnsSinceBandChange: band ? currentTurn - (band.lastAdjustedAtTurn ?? 0) : null,
    cooldownTurns: INTERVENTION_POLICY_COOLDOWN_TURNS,
  });
  if (action === "release" && band) {
    await writeBand({ _id: countryId, "interventionPolicy.setAtTurn": band.setAtTurn }, null);
    return action;
  }
  if (action !== "set") return "none";

  const baseRate = fx.baseRate > 0 ? fx.baseRate : (INITIAL_RATES[countryId] ?? 0);
  if (!(baseRate > 0)) return "none";
  const target = defenceBand(fx.rate, {
    floor: baseRate * RATE_FLOOR_MULTIPLIER,
    ceiling: baseRate * RATE_CEILING_MULTIPLIER,
  });
  if (!target) return "none";
  const chair = inputs
    ? { name: inputs.chairName }
    : await nppsCollection<{ _id: ObjectId; name?: string }>(db).findOne(
        { _id: bank.chairNppId },
        { projection: { name: 1 } }
      );
  const policy: InterventionPolicy = {
    floor: target.floor,
    ceiling: target.ceiling,
    setByCharacterId: bank.chairNppId,
    setByCharacterName: chair?.name ? `${chair.name} (autonomous chair)` : "Autonomous chair",
    setAtTurn: currentTurn,
    lastAdjustedAtTurn: currentTurn,
    recentInterventions: [],
  };
  // Only into an empty slot: a band a person set between the read and now wins.
  await writeBand({ _id: countryId, interventionPolicy: null }, policy);
  return action;
}
