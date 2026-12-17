/**
 * Loads all data needed by `computeMarketDemand` into a typed snapshot.
 *
 * Phase 2: synthetic-only. Phase 3 will extend the snapshot with entity-
 * holdings inputs.
 *
 * Returns null if the country has no `federalBudget` document (e.g. invalid
 * country code or never-seeded country).
 */

import { snapshotBudgetProjection } from "./snapshotBudgetProjection";
import type { Db, ObjectId } from "mongodb";
import type { Bond } from "@/lib/db/types";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { PoliticalMetricsDoc } from "@/lib/db/types/politicalMetrics";
import { getEffectiveRate } from "@/lib/db/types/centralBank";
import { currentSovereignCreditRating } from "@/lib/budget/rules/sovereignRate";
import {
  getNationalBudgetId,
  sovereignRolloverFromBonds,
  SOVEREIGN_ISSUANCE_INTERVAL_TURNS,
} from "@/lib/bonds/sovereign";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { FX_DEPRECIATION_LOOKBACK_TURNS, RECOVERY_CREDIBILITY_RATE_DISCOUNT } from "./constants";
import type { FundedTreasuries } from "@/lib/bonds/rules/sovereignCash";
import {
  computeRequiredIssuance,
  requiredIssuanceForBudget,
  issuanceBudgetProjection,
} from "./requiredIssuance";
import { qualifyingHoldingsFace, sumQualifyingEntitySovereignHoldings } from "./entityHoldings";
import type { SovereignDemandSnapshot } from "./types";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";

export async function loadCountrySovereignSnapshot(
  db: Db,
  countryCode: string,
  currentTurn: number,
  // Only the auction uses this input. Its budget and issuance were just
  // read inside this same settlement transaction, before any writes.
  auction?: { budget: SnapshotBudget; requiredIssuance: number }
): Promise<SovereignDemandSnapshot | null> {
  // Reject country codes not in COUNTRY_CONFIGS up-front so getNationalBudgetId
  // doesn't crash on an unknown id. Treats unknown codes as "no budget."
  if (!COUNTRY_CONFIGS[countryCode as CountryId]) return null;

  // Use the canonical helper for the US-legacy `_id: "federal"` mapping
  // (and any future direct-election country that adopts the same convention).
  const budgetId = getNationalBudgetId(countryCode as CountryId);
  const federalBudget =
    auction?.budget ??
    (await federalBudgetCollection(db).findOne(
      { _id: budgetId },
      {
        projection: snapshotBudgetProjection,
      }
    ));
  if (!federalBudget) return null;

  const centralBank = await centralBanksCollection(db).findOne(
    { _id: countryCode },
    { projection: { primeRate: 1 } }
  );

  // `countryCode` is already known to be a real country: the COUNTRY_CONFIGS
  // guard at the top of this function returned null otherwise.
  const boards = await politicalMetricsCollection(db)
    .find({ countryId: countryCode as CountryId }, { projection: { values: 1 } })
    .toArray();

  const exchange = exchangeRatesCollection(db);
  const recentRate = await exchange.findOne(
    { _id: countryCode },
    { projection: recentFxProjection }
  );
  const exchangeRate = needsFullFxHistory(recentRate, currentTurn)
    ? await exchange.findOne({ _id: countryCode }, { projection: { rate: 1, rateHistory: 1 } })
    : recentRate;

  const [entityHoldings, requiredIssuance] = await Promise.all([
    sumQualifyingEntitySovereignHoldings(db, countryCode),
    auction?.requiredIssuance ?? computeRequiredIssuance(db, countryCode, currentTurn),
  ]);

  return assembleSovereignSnapshot({
    countryCode,
    currentTurn,
    federalBudget,
    centralBank,
    boards,
    exchangeRate,
    entityHoldings,
    requiredIssuance,
  });
}

type SnapshotBudget = Pick<
  FederalBudget,
  | "debtToGdpRatio"
  | "economicFactors"
  | "creditRating"
  | "recoveryCredibilityBonusUntilTurn"
  | "lastDefaultTurn"
  | "crisisChoice"
  | "sovereignCrisisState"
>;

function assembleSovereignSnapshot(input: {
  countryCode: string;
  currentTurn: number;
  federalBudget: SnapshotBudget;
  centralBank: Pick<CentralBank, "primeRate"> | null;
  boards: Array<Pick<PoliticalMetricsDoc, "values">>;
  exchangeRate: Pick<ExchangeRate, "rate" | "rateHistory"> | null;
  entityHoldings: number;
  requiredIssuance: number;
}): SovereignDemandSnapshot {
  const { countryCode, currentTurn, federalBudget, centralBank } = input;
  return {
    countryCode,
    currentTurn,
    debtToGdp: federalBudget.debtToGdpRatio,
    // AHD stores inflationRate as percentage points (e.g. 3.94 = 3.94%; see
    // budgetCalculations.ts which divides by 100). Demand formula expects a
    // fraction (0.05 = 5%); normalize here.
    inflationRate: federalBudget.economicFactors.inflationRate / 100,
    trust: computeTrust(input.boards),
    sovereignCouponRate: applyRecoveryCredibilityBonus(
      centralBank
        ? getEffectiveRate(
            centralBank.primeRate,
            currentSovereignCreditRating(federalBudget, currentTurn)
          )
        : 0,
      federalBudget.recoveryCredibilityBonusUntilTurn ?? null,
      currentTurn
    ),
    fxDepreciationRate10t: computeFxDepreciation(input.exchangeRate, currentTurn),
    turnsSinceLastDefault:
      federalBudget.lastDefaultTurn !== null && federalBudget.lastDefaultTurn !== undefined
        ? currentTurn - federalBudget.lastDefaultTurn
        : null,
    entityHoldings: input.entityHoldings,
    requiredIssuance: input.requiredIssuance,
  };
}

/**
 * `loadCountrySovereignSnapshot` for many countries at once, for the bond
 * turn's pool pass, which needs every sovereign issuer's snapshot.
 *
 * This reads each collection once for the whole list. The pool pass
 * uses gross maturing face. The individual auction accounts for the
 * pool's appetite for an exchange before issuing debt. Callers must not
 * interleave writes to these collections with the call, the same condition
 * under which the per-country loads agreed with each other.
 *
 * Every requested code gets an entry; `null` means what it means for the
 * single loader (unknown country or no national budget). An optional map
 * receives maturing face by denomination for the pool pass.
 */
export async function loadCountrySovereignSnapshots(
  db: Db,
  countryCodes: readonly string[],
  currentTurn: number,
  rolloverByCurrency?: Map<string, number>,
  preloadedBonds?: Promise<readonly Bond[]> | readonly Bond[],
  accounting?: FundedTreasuries
): Promise<Map<string, SovereignDemandSnapshot | null>> {
  const out = new Map<string, SovereignDemandSnapshot | null>();
  const known = [...new Set(countryCodes)].filter(
    (code) => !!COUNTRY_CONFIGS[code as CountryId]
  ) as CountryId[];
  for (const code of countryCodes) out.set(code, null);
  if (known.length === 0 && !rolloverByCurrency) return out;

  const budgetIdByCountry = new Map(known.map((code) => [code, getNationalBudgetId(code)]));
  const rolloverWindow = {
    $gte: currentTurn,
    $lt: currentTurn + SOVEREIGN_ISSUANCE_INTERVAL_TURNS,
  };
  const activeBonds =
    preloadedBonds !== undefined
      ? Promise.resolve(preloadedBonds)
      : bondsCollection(db)
          .find(
            {
              issuerType: "sovereign",
              matured: false,
              defaulted: false,
              ...(rolloverByCurrency ? {} : { countryId: { $in: known } }),
            },
            {
              projection: {
                countryId: 1,
                currencyCode: 1,
                maturityTurn: 1,
                totalIssued: 1,
                "holders.corporationId": 1,
                "holders.units": 1,
              },
            }
          )
          .toArray();
  const [budgets, centralBanks, boards, exchangeRates, imfCorp, bonds] =
    known.length > 0
      ? await Promise.all([
          federalBudgetCollection(db)
            .find({ _id: { $in: [...budgetIdByCountry.values()] } } as never, {
              projection: {
                ...snapshotBudgetProjection,
                ...issuanceBudgetProjection,
                "debt.principal": 1,
              },
            })
            .toArray(),
          centralBanksCollection(db)
            .find({ _id: { $in: known } } as never, { projection: { primeRate: 1 } })
            .toArray(),
          // `values` whole: the trust key is the literal dotted name
          // "governance.integrity", which a projection path cannot address.
          politicalMetricsCollection(db)
            .find({ countryId: { $in: known } }, { projection: { countryId: 1, values: 1 } })
            .toArray(),
          loadExchangeRateHistory(db, known, currentTurn),
          corporationsCollection<{ _id: ObjectId }>(db).findOne(
            { imfInstitution: true },
            { projection: { _id: 1 } }
          ),
          activeBonds,
        ])
      : ([[], [], [], [], null, await activeBonds] as const);

  if (rolloverByCurrency) {
    for (const { currencyCode, maturityTurn, totalIssued } of bonds) {
      if (
        !currencyCode ||
        typeof maturityTurn !== "number" ||
        !(maturityTurn >= rolloverWindow.$gte && maturityTurn < rolloverWindow.$lt)
      )
        continue;
      const face = typeof totalIssued === "number" && totalIssued > 0 ? totalIssued : 0;
      rolloverByCurrency.set(currencyCode, (rolloverByCurrency.get(currencyCode) ?? 0) + face);
    }
  }

  const budgetById = new Map(budgets.map((doc) => [String(doc._id), doc]));
  const bankById = new Map(centralBanks.map((doc) => [String(doc._id), doc]));
  const rateById = new Map(exchangeRates.map((doc) => [String(doc._id), doc]));
  // Grouping keeps each country's rows in the order the query returned them,
  // the order its own single-country query would have returned them in.
  const boardsByCountry = groupBy(boards, (doc) => String(doc.countryId));
  const bondsByCountry = groupBy(bonds, (doc) => String(doc.countryId));
  const imfCorpIdStr = imfCorp?._id.toString();

  for (const code of known) {
    const federalBudget = budgetById.get(budgetIdByCountry.get(code)!);
    if (!federalBudget) continue;
    const countryBonds = bondsByCountry.get(code) ?? [];
    out.set(
      code,
      assembleSovereignSnapshot({
        countryCode: code,
        currentTurn,
        federalBudget,
        centralBank: bankById.get(code) ?? null,
        boards: boardsByCountry.get(code) ?? [],
        exchangeRate: rateById.get(code) ?? null,
        entityHoldings: qualifyingHoldingsFace(countryBonds, imfCorpIdStr),
        requiredIssuance: requiredIssuanceForBudget(
          federalBudget,
          sovereignRolloverFromBonds(countryBonds, federalBudget.debt?.principal, currentTurn),
          code,
          accounting
        ),
      })
    );
  }
  return out;
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const group = groups.get(k);
    if (group) group.push(row);
    else groups.set(k, [row]);
  }
  return groups;
}

/**
 * Phase 11a recovery credibility bonus: discount the country's effective
 * sovereign coupon rate by `RECOVERY_CREDIBILITY_RATE_DISCOUNT` pp while the
 * stamp is in the future. Rate is stored as percentage points (5.0 = 5%
 * APR), so the constant is subtracted directly. Floors at 0.
 */
function applyRecoveryCredibilityBonus(
  rawRate: number,
  bonusUntilTurn: number | null,
  currentTurn: number
): number {
  if (bonusUntilTurn === null || bonusUntilTurn <= currentTurn) return rawRate;
  return Math.max(0, rawRate - RECOVERY_CREDIBILITY_RATE_DISCOUNT);
}

/**
 * Mean public trust across regions, normalized to 0..1.
 *
 * Reads `governance.integrity`, the same family `applyLegacyTrustDelta`
 * writes. These must name the same board or the trust loop does not close.
 * Board values are on the 0-100 scale.
 */
function computeTrust(boards: Array<Pick<PoliticalMetricsDoc, "values">>): number {
  if (boards.length === 0) return 0.5; // neutral if missing
  const sum = boards.reduce((acc, doc) => acc + (doc.values?.["governance.integrity"] ?? 50), 0);
  return Math.max(0, Math.min(1, sum / boards.length / 100));
}

const FX_HISTORY_SLICE = FX_DEPRECIATION_LOOKBACK_TURNS + 5;
const recentFxProjection = { rate: 1, rateHistory: { $slice: -FX_HISTORY_SLICE } };

function needsFullFxHistory(exchange: Pick<ExchangeRate, "rateHistory"> | null, turn: number) {
  const history = exchange?.rateHistory;
  const threshold = turn - FX_DEPRECIATION_LOOKBACK_TURNS;
  // A truncated history wholly to either side of the threshold can hide the chosen rate.
  return (
    history?.length === FX_HISTORY_SLICE &&
    (history[0].turn >= threshold || history[FX_HISTORY_SLICE - 1].turn < threshold)
  );
}

async function loadExchangeRateHistory(db: Db, countryCodes: string[], currentTurn: number) {
  const exchange = exchangeRatesCollection(db);
  const recent = await exchange
    .find({ _id: { $in: countryCodes } } as never, { projection: recentFxProjection })
    .toArray();
  const needsHistory = recent
    .filter((rate) => needsFullFxHistory(rate, currentTurn))
    .map(({ _id }) => _id);
  if (!needsHistory.length) return recent;
  const full = await exchange
    .find({ _id: { $in: needsHistory } }, { projection: { rate: 1, rateHistory: 1 } })
    .toArray();
  const byId = new Map(full.map((rate) => [rate._id, rate]));
  return recent.map((rate) => byId.get(rate._id) ?? rate);
}

function computeFxDepreciation(
  exchangeRate: Pick<ExchangeRate, "rate" | "rateHistory"> | null,
  currentTurn: number
): number {
  if (!exchangeRate || !exchangeRate.rateHistory || exchangeRate.rateHistory.length === 0) {
    return 0;
  }
  const lookbackTurn = currentTurn - FX_DEPRECIATION_LOOKBACK_TURNS;
  // Use the first snapshot within the window, or the oldest available.
  const sorted = [...exchangeRate.rateHistory].sort((a, b) => a.turn - b.turn);
  const past = sorted.find((s) => s.turn >= lookbackTurn) ?? sorted[0];
  if (!past || past.rate === 0) return 0;
  // Higher current rate = local currency weaker (more local per anchor) = depreciation
  const depreciation = (exchangeRate.rate - past.rate) / past.rate;
  return Math.max(0, depreciation);
}
