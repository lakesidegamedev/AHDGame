/**
 * Autonomous monetary policy weighs inflation, growth and comparable money
 * observations. processNppMonetaryOperations excludes legacy accounting and
 * incomplete observation windows from the money-growth signal.
 */
import { aggregateEuroPolicyIndicators, euroPolicyBankId } from "@/lib/currency/euro/rules";
import { getGdpAnchorRate } from "@/lib/currency/gdpAnchorRate";
import { POLICY_STOCK_VERSIONS } from "./rules/policyGrowth";
import { euroMoneyGrowth } from "./rules/euroGrowth";
import { currentMoneyGrowth } from "./rules/growthSignal";
import { MONEY_ACCOUNTING_VERSION } from "./rules/calculate";
import type { Db } from "mongodb";
import type {
  MonetaryPolicyDecision,
  MonetaryPolicyEvaluation,
  MoneySupplySnapshot,
} from "@/lib/db/types/moneySupply";
import { getInflationTarget } from "@/lib/budget/inflation";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { isBankGovernmentControlled } from "@/lib/centralBank/governance";
import { getBankId } from "@/lib/centralBank/helpers";
import { logger } from "@/lib/observability/logger";
import { getStartingYearForPreset, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import type { CountryId } from "@/lib/constants/countries";
import { getSeedCurrencyCode } from "@/lib/constants/currencies";
import { executeMonetaryOperation, MONETARY_OPERATION_COOLDOWN_TURNS } from "./operations";
import { processCentralBankPolicyFacilities } from "./policyFacilityTurn";
import { resolveEffectiveInflationTarget } from "@/lib/centralBank/rules/policyTarget";
import { LiquidityAdvanceRejected } from "./liquidityAdvance";
import { MonetaryOperationRejected } from "./monetaryOperationJournal";
import { isMoneySupplyEnabledFromConfig } from "./featureFlag";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { moneySupplySnapshotsCollection } from "@/lib/db/repositories/moneySupplySnapshots";

interface NppMonetaryConditions {
  inflation: number;
  targetInflation: number;
  gdpGrowth: number;
  annualizedM2GrowthPct: number | null;
  moneyGrowthReliable: boolean;
  publicFloat: number;
  holdings: number;
  bankReserves: number;
  gdp: number;
  treasuryBalance: number;
  overnightRepoActive?: boolean;
}

export type NppMonetaryDecision =
  | { type: "qe" | "qt"; units: number; rationale: string }
  | { type: "treasury_advance" | "liquidity_injection"; amount: number; rationale: string }
  | { type: "hold"; rationale: string };

export function chooseNppMonetaryOperation(input: NppMonetaryConditions): NppMonetaryDecision {
  const inflationGap = input.inflation - input.targetInflation;
  const excessMoneyGrowth =
    input.moneyGrowthReliable && input.annualizedM2GrowthPct != null
      ? input.annualizedM2GrowthPct - input.gdpGrowth
      : 0;

  if (
    inflationGap <= -3 &&
    input.gdpGrowth <= -3 &&
    input.gdp > 0 &&
    input.treasuryBalance <= -input.gdp * 0.5
  ) {
    return {
      type: "treasury_advance",
      amount: Math.max(1, Math.floor(input.gdp * 0.001)),
      rationale:
        "Emergency anti-deflation financing during a severe recession and acute fiscal stress",
    };
  }

  if ((inflationGap > 1 || excessMoneyGrowth > 6) && input.holdings > 0) {
    return {
      type: "qt",
      units: Math.max(1, Math.floor(input.holdings * 0.1)),
      rationale:
        inflationGap > 1
          ? "Inflation is above target; reduce broad money and normalize the balance sheet"
          : "Broad-money growth materially exceeds real growth; withdraw excess accommodation",
    };
  }

  if (inflationGap > 1 || excessMoneyGrowth > 6) {
    return {
      type: "hold",
      rationale: input.overnightRepoActive
        ? "Tightening is warranted with no sovereign-bond holdings to sell; sterilizing excess broad money via ON RRP alongside rate policy"
        : "Tightening is warranted, but the bank has no sovereign-bond holdings to sell; rely on rate policy",
    };
  }

  if (inflationGap < -0.5 && input.gdpGrowth < 1.5 && input.publicFloat > 0) {
    return {
      type: "qe",
      units: Math.max(1, Math.floor(input.publicFloat * 0.01)),
      rationale: "Inflation is below target and growth is weak; support demand through QE",
    };
  }

  if (
    input.gdpGrowth < 0 &&
    inflationGap <= 0 &&
    input.gdp > 0 &&
    input.bankReserves < input.gdp * 0.005
  ) {
    return {
      type: "liquidity_injection",
      amount: Math.max(1, Math.floor(input.gdp * 0.0025)),
      rationale: "Recession and thin lending reserves threaten credit availability",
    };
  }

  return {
    type: "hold",
    rationale: "Inflation, growth, broad money, and liquidity remain within the policy corridor",
  };
}

export async function processNppMonetaryOperations(
  db: Db,
  turn: number,
  currentYear?: number | null
): Promise<{ banksProcessed: number; evaluationsRecorded: number; operationsExecuted: number }> {
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { moneySupplyEnabled: 1 } }
  );
  if (!isMoneySupplyEnabledFromConfig(config))
    return { banksProcessed: 0, evaluationsRecorded: 0, operationsExecuted: 0 };
  await processCentralBankPolicyFacilities(db, turn);
  const banks = await centralBanksCollection(db)
    .find(
      {},
      {
        projection: {
          countryId: 1,
          chairMode: 1,
          chairCharacterId: 1,
          chairControlsLocked: 1,
          governmentControlled: 1,
          lastMonetaryOperationTurn: 1,
          reserveBalance: 1,
          targetInflationOverride: 1,
          overnightRepoRate: 1,
          overnightRepoTargetDrain: 1,
        },
      }
    )
    .toArray();
  // Era START year for the government-control gate below, resolved once for the
  // whole sweep — `isBankGovernmentControlledLive` costs an uncached gameState
  // read per call.
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    {
      projection: {
        startingYear: 1,
        preset: 1,
        euroMonetaryUnion: 1,
        nppAutonomyEnabled: 1,
        nppAutonomyLevel: 1,
      },
    }
  );
  const autonomyEnabled =
    gameState?.nppAutonomyEnabled === true ||
    (gameState?.nppAutonomyLevel != null && gameState.nppAutonomyLevel !== "off");
  const startingYear =
    gameState?.startingYear ?? getStartingYearForPreset(gameState?.preset ?? DEFAULT_SEED_PRESET);
  const union = gameState?.euroMonetaryUnion;
  const bankById = new Map(banks.map((bank) => [bank._id, bank]));
  const budgets = await federalBudgetCollection(db)
    .find(
      {},
      {
        projection: { gdp: 1, economicFactors: 1, treasuryBalance: 1, "debt.principal": 1 },
      }
    )
    .toArray();
  const budgetById = new Map(budgets.map((budget) => [String(budget._id), budget]));
  const common = union
    ? aggregateEuroPolicyIndicators(
        Object.keys(union.members).map((id) => {
          const country = id as CountryId;
          const budget = budgetById.get(getNationalBudgetId(country));
          return {
            gdpAnchor: (budget?.gdp ?? NaN) * getGdpAnchorRate(country, gameState?.preset),
            inflationRate: budget?.economicFactors?.inflationRate ?? NaN,
            gdpGrowth: budget?.economicFactors?.gdpGrowth ?? NaN,
            targetInflation: getInflationTarget(country, currentYear),
            neutralRate: 0,
          };
        })
      )
    : undefined;
  const commonMoneyGrowth = union
    ? euroMoneyGrowth(
        union,
        await moneySupplySnapshotsCollection<MoneySupplySnapshot>(db)
          .find(
            {
              currencyCode: {
                $in: [
                  ...new Set(
                    Object.values(union.members).flatMap((member) =>
                      member ? [member.ledgerCurrency] : []
                    )
                  ),
                ],
              },
              turn: { $gte: Math.max(0, turn - TURNS_PER_YEAR), $lte: turn },
              accountingVersion: { $in: POLICY_STOCK_VERSIONS },
            },
            {
              projection: {
                currencyCode: 1,
                turn: 1,
                accountingVersion: 1,
                m2: 1,
                governmentLiquid: 1,
                organizationLiquid: 1,
                overnightRepoBalance: 1,
              },
            }
          )
          .toArray(),
        turn
      )
    : null;
  const bankCountryIds = [...new Set(banks.map((b) => b.countryId as CountryId))];
  const bankCurrencyCodes = [
    ...new Set(
      bankCountryIds.map((cid) =>
        union?.members[cid]
          ? "EUR"
          : getSeedCurrencyCode(cid, gameState?.preset ?? DEFAULT_SEED_PRESET)
      )
    ),
  ];
  const [prefetchedBonds, prefetchedSnapshots] = await Promise.all([
    bankCountryIds.length > 0
      ? bondsCollection(db)
          .find({
            issuerType: "sovereign",
            countryId: { $in: bankCountryIds },
            matured: false,
            defaulted: false,
            $or: [{ publicFloat: { $gt: 0 } }, { centralBankHoldings: { $gt: 0 } }],
          })
          .sort({ maturityTurn: -1 })
          .toArray()
      : Promise.resolve([]),
    bankCurrencyCodes.length > 0
      ? moneySupplySnapshotsCollection<MoneySupplySnapshot>(db)
          .find(
            { currencyCode: { $in: bankCurrencyCodes }, turn: { $lte: turn } },
            {
              sort: { turn: -1 },
              projection: {
                currencyCode: 1,
                turn: 1,
                accountingVersion: 1,
                annualizedM2GrowthPct: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
  ]);
  const bondByCountry = new Map<string, (typeof prefetchedBonds)[number]>();
  for (const row of prefetchedBonds) {
    if (row.countryId && !bondByCountry.has(row.countryId)) {
      bondByCountry.set(row.countryId, row);
    }
  }
  const latestSnapshotByCurrency = new Map<string, MoneySupplySnapshot>();
  for (const row of prefetchedSnapshots) {
    if (row.currencyCode && !latestSnapshotByCurrency.has(row.currencyCode)) {
      latestSnapshotByCurrency.set(row.currencyCode, row);
    }
  }
  const evalOps: Array<{
    updateOne: {
      filter: { _id: (typeof banks)[number]["_id"] };
      update: { $set: { lastMonetaryPolicyEvaluation: MonetaryPolicyEvaluation } };
    };
  }> = [];
  let banksProcessed = 0;
  let operationsExecuted = 0;
  let evaluationsRecorded = 0;
  for (const bank of banks) {
    const countryId = bank.countryId as CountryId;
    // Operations execute against the country's own bank document. A leftover
    // document carrying the same countryId (a dormant shared bank in a world
    // without its union) passed the cooldown check on its own fields, was
    // refused on the real bank's cooldown, and sized the operation from the
    // wrong reserves.
    if (bank._id !== getBankId(countryId)) continue;
    const member = union?.members[countryId];
    const authority = member ? bankById.get(euroPolicyBankId(countryId, union)) : bank;
    const isAutonomousAuthority =
      authority != null &&
      !authority.chairControlsLocked &&
      (authority.chairMode === "npp" ||
        (autonomyEnabled && authority.chairMode == null && authority.chairCharacterId == null));
    if (!isAutonomousAuthority) continue;
    if (member && !common) continue;
    banksProcessed++;
    if (
      bank.lastMonetaryOperationTurn != null &&
      turn - bank.lastMonetaryOperationTurn < MONETARY_OPERATION_COOLDOWN_TURNS
    )
      continue;
    // A government-controlled bank runs no autonomous open-market operations,
    // for the same reason it sets no autonomous rate: monetary policy is the
    // Treasury's, and the technocrat chair holds no authority to act on its own.
    if (isBankGovernmentControlled(authority, authority.countryId as CountryId, startingYear))
      continue;
    const currencyCode = member
      ? "EUR"
      : getSeedCurrencyCode(countryId, gameState?.preset ?? DEFAULT_SEED_PRESET);
    const budget = budgetById.get(getNationalBudgetId(countryId));
    const bond = bondByCountry.get(countryId) ?? null;
    const moneySupply = member ? null : (latestSnapshotByCurrency.get(currencyCode) ?? null);
    if (!budget) continue;
    const inflation =
      (member ? common?.inflationRate : budget.economicFactors?.inflationRate) ??
      getInflationTarget(countryId, currentYear);
    const baseTarget =
      (member ? common?.targetInflation : undefined) ?? getInflationTarget(countryId, currentYear);
    const targetInflation = resolveEffectiveInflationTarget(
      baseTarget,
      bank.targetInflationOverride
    );
    const gdpGrowth = (member ? common?.gdpGrowth : budget.economicFactors?.gdpGrowth) ?? 2;
    const moneyGrowth = member ? commonMoneyGrowth : currentMoneyGrowth(moneySupply);
    const decision = chooseNppMonetaryOperation({
      inflation,
      targetInflation,
      gdpGrowth,
      annualizedM2GrowthPct: moneyGrowth,
      moneyGrowthReliable: moneyGrowth != null,
      publicFloat: bond?.publicFloat ?? 0,
      holdings: bond?.centralBankHoldings ?? 0,
      bankReserves: bank.reserveBalance ?? 0,
      gdp: budget.gdp ?? 0,
      treasuryBalance: budget.treasuryBalance ?? -(budget.debt?.principal ?? 0),
      overnightRepoActive:
        typeof bank.overnightRepoRate === "number" &&
        bank.overnightRepoRate > 0 &&
        (bank.overnightRepoTargetDrain ?? 0) > 0,
    });
    const evaluation: MonetaryPolicyEvaluation = {
      accountingVersion: MONEY_ACCOUNTING_VERSION,
      turn,
      decision: decision.type as MonetaryPolicyDecision,
      rationale: decision.rationale,
      inflation,
      targetInflation,
      gdpGrowth,
      annualizedM2GrowthPct: moneyGrowth,
      moneyGrowthReliable: moneyGrowth != null,
      bankReserves: bank.reserveBalance ?? 0,
      gdp: budget.gdp ?? 0,
      createdAt: new Date(),
    };

    if (decision.type !== "hold") {
      try {
        await executeMonetaryOperation(db, {
          countryId,
          operationId: `npp-${decision.type === "liquidity_injection" ? "liquidity" : decision.type}-${bank._id}-${turn}`,
          type: decision.type,
          ...((decision.type === "qe" || decision.type === "qt") && bond
            ? { units: decision.units, bondId: bond._id.toString() }
            : "amount" in decision
              ? { amount: decision.amount }
              : {}),
          turn,
          actorName: `${authority._id} Monetary Committee`,
          actorClass: "npp",
          reason: decision.rationale,
        });
        operationsExecuted++;
      } catch (error) {
        // A refused command (cooldown, another pending command, no bond units)
        // skips this bank; it must not abort the sweep for every bank after it.
        if (
          !(error instanceof LiquidityAdvanceRejected) &&
          !(error instanceof MonetaryOperationRejected)
        )
          throw error;
        logger.warn("nppMonetaryOperations", "Monetary operation refused", {
          bankId: bank._id,
          countryId,
          type: decision.type,
          turn,
          reason: error.message,
        });
      }
    }
    evalOps.push({
      updateOne: {
        filter: { _id: bank._id },
        update: { $set: { lastMonetaryPolicyEvaluation: evaluation } },
      },
    });
    evaluationsRecorded++;
  }
  if (evalOps.length > 0) {
    await centralBanksCollection(db).bulkWrite(evalOps, { ordered: false });
  }
  return { banksProcessed, evaluationsRecorded, operationsExecuted };
}
