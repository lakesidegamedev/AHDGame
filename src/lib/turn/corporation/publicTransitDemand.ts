/**
 * Turn-side shell for the opt-in Public Transit vs. Automobiles & Highways
 * mobility demand stage (`gameConfig.producerPublicTransitStage >= 1`).
 *
 * Loads enacted primary transit & highway laws (`statePolicies`) and canonical
 * state/regional budget cash (`regionalBudgets` -> `financing.cash`, else
 * `stateBudgets` -> `balance`), then delegates all formulas to the portable
 * rules module `src/lib/market/producerMarket/rules/mobilityDemand.ts`.
 * Never runs when the switch is off.
 */
import type { Db } from "mongodb";
import type { MoneyMove } from "@/lib/banking/moneyMove";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import type { CommodityType } from "@/lib/constants/commodities";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { currencyForCountry } from "@/lib/currency/sectorFxSpread";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import {
  statePublicFundingMoves,
  type StateBudgetCashSource,
} from "@/lib/market/producerMarket/liveFundingRules";
import {
  applyMobilityWeightsToProducts,
  applyPublicMobilityFunding,
  clampStateTransportFunding,
  extractTransportFundingIndexes,
  resolveBuiltMobilityScoresFromMetrics,
  resolveStateTransportFundingIndexes,
  type EnactedTransportPolicyRow,
  type FundingEntryWithBudgetLines,
  type MobilityHouseholdWeights,
  type StateMobilityInput,
  type StateMobilityProfile,
  type StateTransportFundingEntry,
} from "@/lib/market/producerMarket/rules/mobilityDemand";
import { publicOrders } from "@/lib/market/producerMarket/shadowRules";
import type { CorporationLookups } from "./types";

export { applyMobilityWeightsToProducts };

const LAW_COUNTRY_PREFIXES = ["us", "uk", "ca", "de", "jp", "cn", "ru", "dd"] as const;

export const PRIMARY_TRANSPORT_LAW_IDS: readonly string[] = LAW_COUNTRY_PREFIXES.flatMap((cc) => [
  `${cc}.infrastructure.transit.primary`,
  `${cc}.infrastructure.highways.primary`,
]);

export function stateBudgetKey(countryId: string, stateId: string): string {
  return `${countryId}:${stateId}`;
}

/**
 * Loads enacted primary transit and highway law levels in one filtered read.
 * Only called when `producerPublicTransitStage >= 1`.
 */
export async function loadEnactedTransportPolicyLevels(
  db: Db
): Promise<ReturnType<typeof extractTransportFundingIndexes>> {
  const rows = await statePoliciesCollection<EnactedTransportPolicyRow>(db)
    .find(
      { legislationTypeId: { $in: [...PRIMARY_TRANSPORT_LAW_IDS] } },
      {
        projection: {
          scope: 1,
          stateId: 1,
          countryId: 1,
          legislationTypeId: 1,
          policyOptionIndex: 1,
        },
      }
    )
    .toArray();
  return extractTransportFundingIndexes(rows);
}

/**
 * Loads each state's canonical cash budget (`regionalBudgets.financing.cash`
 * when a regional budget document exists for the region, otherwise
 * `stateBudgets.balance`), matching `src/lib/budget/regionalCash.ts` and
 * `src/lib/budget/regionalDebtTurn.ts`.
 *
 * Only called when `producerPublicTransitStage >= 1` and at least one state
 * has enacted transport spending.
 */
export async function loadStatePublicFundingBudgets(
  db: Db,
  states: ReadonlyArray<{ stateId: string; countryId: string }>
): Promise<Map<string, StateBudgetCashSource>> {
  const out = new Map<string, StateBudgetCashSource>();
  const uniqueIds = [...new Set(states.map((s) => s.stateId).filter(Boolean))];
  if (uniqueIds.length === 0) return out;

  const [regionalDocs, stateDocs] = await Promise.all([
    regionalBudgetsCollection<{
      _id: string;
      countryId?: string;
      financing?: { cash?: number };
    }>(db)
      .find(
        { _id: { $in: uniqueIds } },
        { projection: { _id: 1, countryId: 1, "financing.cash": 1 } }
      )
      .toArray(),
    stateBudgetsCollection<{
      _id: string;
      stateId?: string;
      countryId?: string;
      balance?: number;
    }>(db)
      .find(
        { $or: [{ stateId: { $in: uniqueIds } }, { _id: { $in: uniqueIds } }] },
        { projection: { _id: 1, stateId: 1, countryId: 1, balance: 1 } }
      )
      .toArray(),
  ]);

  const regionalByKey = new Map<
    string,
    { budgetId: string; countryId: string; stateId: string; cashLocal: number }
  >();
  for (const r of regionalDocs) {
    const stateId = String(r._id);
    const countryId = String(r.countryId ?? "");
    if (!countryId) continue;
    const raw = r.financing?.cash;
    const cashLocal = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
    regionalByKey.set(stateBudgetKey(countryId, stateId), {
      budgetId: stateId,
      countryId,
      stateId,
      cashLocal,
    });
  }

  const stateByKey = new Map<
    string,
    { budgetId: string; countryId: string; stateId: string; cashLocal: number }
  >();
  const stateByBareId = new Map<string, { budgetId: string; stateId: string; cashLocal: number }>();
  for (const sb of stateDocs) {
    const stateId = String(sb.stateId ?? sb._id);
    const raw = sb.balance;
    const cashLocal = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
    const budgetId = String(sb._id);
    if (sb.countryId) {
      stateByKey.set(stateBudgetKey(String(sb.countryId), stateId), {
        budgetId,
        countryId: String(sb.countryId),
        stateId,
        cashLocal,
      });
    } else {
      stateByBareId.set(stateId, { budgetId, stateId, cashLocal });
    }
  }

  for (const { stateId, countryId } of states) {
    if (!stateId || !countryId) continue;
    const key = stateBudgetKey(countryId, stateId);
    if (out.has(key)) continue;
    const regional = regionalByKey.get(key);
    if (regional) {
      out.set(key, {
        collection: "regionalBudgets",
        budgetId: regional.budgetId,
        path: "financing.cash",
        countryId,
        stateId,
        cashLocal: regional.cashLocal,
      });
      continue;
    }
    const stateDoc = stateByKey.get(key) ?? stateByBareId.get(stateId);
    if (stateDoc) {
      out.set(key, {
        collection: "stateBudgets",
        budgetId: stateDoc.budgetId,
        path: "balance",
        countryId,
        stateId,
        cashLocal: stateDoc.cashLocal,
      });
    }
  }
  return out;
}

function fxRateForCountry(lookups: CorporationLookups, countryId: string): number {
  const budget = lookups.federalBudgets.find((b) => String(b.countryId) === countryId);
  const code = (budget && resolveCountryCurrencyCode(budget)) || currencyForCountry(countryId);
  const rate = code ? lookups.exchangeRatesByCurrency.get(code as never) : undefined;
  return rate != null && Number.isFinite(rate) && rate > 0 ? rate : 1;
}

/**
 * Builds the opt-in mobility overlay: reallocates federal infrastructure
 * without double-counting, produces separate per-state transport procurement
 * capped to each state/regional budget's real cash when provided, and returns
 * per-state household mobility weights.
 */
export function buildPublicTransitOverlay<T extends FundingEntryWithBudgetLines>(input: {
  funding: readonly T[];
  lookups: CorporationLookups;
  states: ReadonlyArray<{
    _id: unknown;
    countryId?: string;
    gdp?: number;
    population?: number;
  }>;
  plantShareByCountry: ReadonlyMap<string, number>;
  enactedPolicies?: ReturnType<typeof extractTransportFundingIndexes>;
  basket?: Readonly<Partial<Record<CommodityType, number>>>;
  /**
   * Canonical state/regional budget cash balances keyed by `${countryId}:${stateId}`.
   * When provided, every state's transport outlay is capped to its real available
   * cash (missing budget docs default to 0 cash).
   */
  statePublicBudgets?: ReadonlyMap<string, StateBudgetCashSource>;
}): {
  funding: T[];
  stateTransportFunding: StateTransportFundingEntry[];
  profilesByState: Map<string, StateMobilityProfile>;
  householdWeightsByState: Map<string, MobilityHouseholdWeights>;
} {
  const { lookups } = input;
  const mobilityStates: StateMobilityInput[] = [];
  for (const s of input.states) {
    const countryId = s.countryId ?? "";
    if (!countryId) continue;
    const stateId = String(s._id);
    const rate = fxRateForCountry(lookups, countryId);
    const rawStateTransport = lookups.stateTransportSpendingByState?.get(stateId) ?? 0;
    const built = resolveBuiltMobilityScoresFromMetrics({
      politicalBoard: lookups.politicalBoardByState?.get(stateId),
      legacyInfrastructure: lookups.stateMetricsByState?.get(stateId)?.infrastructure,
    });
    const enacted = input.enactedPolicies
      ? resolveStateTransportFundingIndexes(countryId, stateId, input.enactedPolicies)
      : {};
    const stateBudget = input.statePublicBudgets?.get(stateBudgetKey(countryId, stateId));
    mobilityStates.push({
      stateId,
      countryId,
      population: s.population ?? lookups.statePopulationByState?.get(stateId) ?? 0,
      gdpWeight: Math.max(0, s.gdp ?? 0),
      transitScore: built.transitScore,
      highwayScore: built.highwayScore,
      transitFundingIndex: enacted.transitFundingIndex,
      highwayFundingIndex: enacted.highwayFundingIndex,
      incomeShares: lookups.stateIncomeSharesByState?.get(stateId),
      povertyRatePct: lookups.stateMetricsByState?.get(stateId)?.economic?.povertyRate?.value,
      stateTransportAnnualAnchor: rawStateTransport > 0 ? rawStateTransport / rate : 0,
      ...(input.statePublicBudgets
        ? {
            stateTransportCashAnchor:
              stateBudget && stateBudget.cashLocal > 0 ? stateBudget.cashLocal / rate : 0,
          }
        : {}),
    });
  }
  return applyPublicMobilityFunding({
    funding: input.funding,
    states: mobilityStates,
    plantShareByCountry: input.plantShareByCountry,
    turnsPerYear: TURNS_PER_YEAR,
    basket: input.basket,
  });
}

interface StatePublicFundingClaim {
  funding: StateTransportFundingEntry;
  budget: StateBudgetCashSource;
}

interface StatePublicFundingJournal {
  _id: string;
  kind: string;
  legs: MoneyMove["legs"];
  statePublicFunding?: StatePublicFundingClaim;
  statePublicFundingBatch?: StatePublicFundingClaim[];
}

type ClaimedStatePublicFunding = StatePublicFundingClaim & { replay?: MoneyMove };

async function readClaimedStatePublicFunding(db: Db, worldEpoch: string, turn: number) {
  const prefix = `producer-state-public-funding:${worldEpoch}:${turn}:`;
  const journal = await bankMoneyMovesCollection<StatePublicFundingJournal>(db)
    .find(
      { _id: { $gte: prefix, $lt: prefix + "\uFFFF" } },
      { projection: { kind: 1, legs: 1, statePublicFunding: 1, statePublicFundingBatch: 1 } }
    )
    .toArray();
  return journal.flatMap<ClaimedStatePublicFunding>((row) =>
    row.statePublicFunding
      ? [
          {
            ...row.statePublicFunding,
            replay: { key: row._id, kind: row.kind, turn, legs: row.legs },
          },
        ]
      : (row.statePublicFundingBatch ?? [])
  );
}

export interface PublicTransitReads {
  enactedPolicies: Awaited<ReturnType<typeof loadEnactedTransportPolicyLevels>>;
  claimedStatePublicFunding: readonly ClaimedStatePublicFunding[];
}

export async function prefetchPublicTransitReads(
  db: Db,
  worldEpoch: string,
  turn: number
): Promise<PublicTransitReads> {
  const [enactedPolicies, claimedStatePublicFunding] = await Promise.all([
    loadEnactedTransportPolicyLevels(db),
    readClaimedStatePublicFunding(db, worldEpoch, turn),
  ]);
  return { enactedPolicies, claimedStatePublicFunding };
}

/** Loads enacted transport laws and canonical state/regional cash in parallel and builds the mobility overlay. */
export async function loadPublicTransitOverlay<T extends FundingEntryWithBudgetLines>(
  db: Db,
  input: {
    worldEpoch: string;
    turn: number;
    funding: readonly T[];
    lookups: CorporationLookups;
    states: ReadonlyArray<{ _id: unknown; countryId?: string; gdp?: number; population?: number }>;
    plantShareByCountry: ReadonlyMap<string, number>;
    basket?: Readonly<Partial<Record<CommodityType, number>>>;
    prefetched?: PublicTransitReads;
  }
) {
  const transportStates = input.states
    .filter(
      (s) =>
        Boolean(s.countryId) &&
        (input.lookups.stateTransportSpendingByState?.get(String(s._id)) ?? 0) > 0
    )
    .map((s) => ({ stateId: String(s._id), countryId: String(s.countryId) }));
  const [{ enactedPolicies, claimedStatePublicFunding }, statePublicBudgets] = await Promise.all([
    input.prefetched ?? prefetchPublicTransitReads(db, input.worldEpoch, input.turn),
    transportStates.length > 0
      ? loadStatePublicFundingBudgets(db, transportStates)
      : new Map<string, StateBudgetCashSource>(),
  ]);
  const overlay = buildPublicTransitOverlay({
    ...input,
    enactedPolicies,
    statePublicBudgets,
  });
  const stateTransportFunding = new Map(
    overlay.stateTransportFunding.map((entry) => [
      stateBudgetKey(entry.countryId, entry.stateId),
      entry,
    ])
  );
  for (const { funding, budget } of claimedStatePublicFunding) {
    const key = stateBudgetKey(funding.countryId, funding.stateId);
    stateTransportFunding.set(key, funding);
    statePublicBudgets.set(key, budget);
  }
  return {
    ...overlay,
    stateTransportFunding: [...stateTransportFunding.values()],
    statePublicBudgets,
    claimedStatePublicFunding,
  };
}

/** Builds per-state public transport purchase orders from funded state transport entries. */
export function buildStatePublicBuyerOrders(input: {
  stateTransportFunding: readonly StateTransportFundingEntry[];
  statePublicAccountId: (countryId: string, stateId: string) => string;
  tagCountry: (countryId: string | undefined) => { countryId?: string };
  referencePrice: (commodity: CommodityType, stateId: string) => number | null;
  priceHeadroom: number;
}) {
  return publicOrders(
    input.stateTransportFunding.map((s) => ({
      accountId: input.statePublicAccountId(s.countryId, s.stateId),
      ...input.tagCountry(s.countryId),
      lines: s.lines,
    })),
    (c, book) =>
      input.referencePrice(c as CommodityType, book.startsWith("state:") ? book.slice(6) : ""),
    input.priceHeadroom
  );
}

/**
 * Plans guarded state/regional budget funding moves for state transport buyers
 * on every fiscal setting (never draws federal cash and never mints money).
 */
export function planStatePublicFundingMoves(input: {
  worldEpoch: string;
  turn: number;
  stateTransportFunding: readonly StateTransportFundingEntry[] | undefined;
  statePublicBudgets: ReadonlyMap<string, StateBudgetCashSource> | null | undefined;
  claimedStatePublicFunding?: readonly ClaimedStatePublicFunding[];
  countryCurrency: ReadonlyMap<string, CurrencyCode>;
  rateOf: (code: string | null | undefined) => number;
  statePublicWallet: (countryId: string, stateId: string) => string;
}) {
  const statePublicFunded = new Map<string, StateBudgetCashSource>();
  const claims = new Map(
    input.claimedStatePublicFunding?.map((row) => {
      const { countryId, stateId } = row.funding;
      return [stateBudgetKey(countryId, stateId), row] as const;
    })
  );
  const moves = (input.stateTransportFunding ?? []).flatMap((s) => {
    const key = stateBudgetKey(s.countryId, s.stateId);
    const claim = claims.get(key);
    if (claim) {
      statePublicFunded.set(key, claim.budget);
      return claim.replay ? [claim.replay] : [];
    }
    const budget = input.statePublicBudgets?.get(key);
    if (!budget || !(budget.cashLocal > 0)) return [];
    const currency = input.countryCurrency.get(s.countryId);
    if (!currency) return [];
    const rate = input.rateOf(currency);
    const amountLocal = clampStateTransportFunding(s.fundingAnchor * rate, budget.cashLocal);
    if (!(amountLocal > 0)) return [];
    statePublicFunded.set(key, budget);
    return statePublicFundingMoves(input.worldEpoch, input.turn, [
      {
        countryId: s.countryId,
        stateId: s.stateId,
        walletId: input.statePublicWallet(s.countryId, s.stateId),
        collection: budget.collection,
        budgetId: budget.budgetId,
        path: budget.path,
        amountLocal,
        currencyCode: currency,
        localPerAnchor: rate,
      },
    ]).map((move) => ({ ...move, record: { statePublicFunding: { funding: s, budget } } }));
  });
  return {
    statePublicFunded: statePublicFunded.size > 0 ? statePublicFunded : null,
    moves,
  };
}
