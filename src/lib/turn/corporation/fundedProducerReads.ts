import { sectorIdHex } from "./sectorTurnSharedCache";
import { type Db, type AnyBulkWriteOperation } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { FISCAL_SCALE_STAGE } from "@/lib/budget/rules/fiscalScale";
import { householdSpendingPowerOn } from "@/lib/market/producerMarket/householdSpendingPowerRules";
import {
  demandScaleRampActive,
  demandScaleRampMeasureOn,
  type DemandScaleRampCountryState,
} from "@/lib/market/producerMarket/rules/demandScaleRamp";
import type { WideEconomyBaseline } from "@/lib/market/producerMarket/wideEconomyRules";
import { producerHouseholdSourceCollection } from "@/lib/db/repositories/producerHouseholdSource";
import { producerWideEconomyBaselineCollection } from "@/lib/db/repositories/producerWideEconomyBaseline";
import { loadLiveHouseholdWalletCashAnchorByCountry } from "./demandScaleRampTurn";
import { loadConsumerEconomyPoolsAndBanks } from "./consumerEconomyTurnHelpers";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { newEntrantProducerBooks } from "@/lib/market/producerMarket/openingState";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";
import type { FundedCountryBookRow } from "@/lib/market/producerMarket/fundedBookRules";
import {
  WIDE_ECONOMY_SHORT_TURNS,
  WIDE_ECONOMY_SURPLUS_TURNS,
} from "@/lib/market/producerMarket/wideEconomyRules";
import { writeFundedTurnBatches } from "./settleFundedProducerTurn";
import { loadBackgroundTraders } from "./backgroundTraders";
import { producerWalletId } from "./producerMarketPhase";
import { readProducerOpeningTurn, readPublicCarryIn } from "./fundedProducerOpening";
import { loadTreasuryFundingBudgets } from "./fundedTreasuryBudgets";
import { prefetchPublicTransitReads } from "./publicTransitDemand";
import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";
import type { CorporationLookups } from "./types";

export function fundedProducerReadBasis({
  exchangeRatesByCurrency: rates,
  federalBudgets,
}: Pick<CorporationLookups, "exchangeRatesByCurrency" | "federalBudgets">) {
  const countryCurrency = new Map<string, CurrencyCode>();
  const budgetIdByCountry = new Map<string, string>();
  for (const budget of federalBudgets) {
    const code = resolveCountryCurrencyCode(budget);
    if (code) countryCurrency.set(String(budget.countryId), code as CurrencyCode);
    if (budget.countryId) budgetIdByCountry.set(String(budget.countryId), String(budget._id));
  }
  const rateOf = (code: string | null | undefined) => {
    const rate = code ? rates.get(code as CurrencyCode) : undefined;
    if (!rate || !Number.isFinite(rate) || rate <= 0)
      throw new Error(`Funded producer turn requires an observed rate for ${code}`);
    return rate;
  };
  return { rates, countryCurrency, budgetIdByCountry, rateOf };
}

type FundedReadStages = Pick<
  ProducerPhysicalEnv,
  | "publicCarryShare"
  | "householdIncomeFloor"
  | "householdSpendingPowerStage"
  | "demandScaleRampStage"
  | "demandScaleRampPaused"
  | "consumerEconomyStage"
  | "stateBudgetsStage"
  | "householdBankDepositsStage"
  | "floatIncomeStage"
  | "externalConsumerStage"
  | "wideEconomyStage"
  | "publicTransitStage"
  | "fiscalScaleStage"
>;

export type FundedEntrantSites = Pick<CorporationLookups, "corporations"> & {
  allSectors: CorporateSector[];
};

type FundedReadInput = {
  worldEpoch: string;
  turn: number;
  env: FundedReadStages;
  preset?: string;
  entrantSites?: Promise<FundedEntrantSites | undefined>;
};

export function startFundedProducerReads(
  db: Db,
  input: FundedReadInput,
  basis: Promise<ReturnType<typeof fundedProducerReadBasis>>,
  cashReady: Promise<unknown> = Promise.resolve()
) {
  const { worldEpoch, turn } = input;
  const incomeFloor = input.env.householdIncomeFloor ?? 0;
  const rampMeasureOn = demandScaleRampMeasureOn(input.env);
  const rampActive = demandScaleRampActive(input.env);
  const consumerEconomyOn = (input.env.consumerEconomyStage ?? 0) >= 1;
  const stateBudgetsOn = consumerEconomyOn || (input.env.stateBudgetsStage ?? 0) >= 1;
  const bankDepositsOn =
    consumerEconomyOn || (input.env.householdBankDepositsStage ?? 0) >= 1 || rampActive;
  const floatIncomeOn = (input.env.floatIncomeStage ?? 0) >= 1;
  const externalConsumerOn = (input.env.externalConsumerStage ?? 0) >= 1;
  const consumerFeaturesOn =
    consumerEconomyOn || stateBudgetsOn || bankDepositsOn || floatIncomeOn || externalConsumerOn;
  const wideEconomyOn = (input.env.wideEconomyStage ?? 0) >= 1;
  const opening = readProducerOpeningTurn(db, worldEpoch, turn);
  const [householdSource, poolsAndBanks, liveWallet, wideBaseline, transit] = [
    incomeFloor > 0 || consumerFeaturesOn || rampMeasureOn
      ? producerHouseholdSourceCollection<{
          _id: string;
          shareByCountry?: Record<string, number>;
          baselineMacroIncomeByState?: Record<string, number>;
          floatDividendsBaselineByCurrency?: Record<string, number>;
          floatCouponsBaselineByCurrency?: Record<string, number>;
          householdBankDepositByState?: Record<string, number>;
          demandScaleRampByCountry?: Record<string, DemandScaleRampCountryState>;
          demandScaleRampShadowByCountry?: Record<string, DemandScaleRampCountryState>;
        }>(db).findOne(
          { _id: worldEpoch },
          {
            projection: {
              shareByCountry: 1,
              baselineMacroIncomeByState: 1,
              floatDividendsBaselineByCurrency: 1,
              floatCouponsBaselineByCurrency: 1,
              householdBankDepositByState: 1,
              demandScaleRampByCountry: 1,
              demandScaleRampShadowByCountry: 1,
            },
          }
        )
      : Promise.resolve(null),
    floatIncomeOn || bankDepositsOn
      ? Promise.all([basis, cashReady]).then(([{ countryCurrency, rateOf }]) =>
          loadConsumerEconomyPoolsAndBanks(db, countryCurrency, rateOf, {
            loadPools: floatIncomeOn,
            loadBanks: bankDepositsOn,
          })
        )
      : Promise.resolve({
          equityPools: [],
          bondPools: [],
          centralBankExternalBroadMoneyByCountry: new Map<string, number>(),
          centralBankCashLocalById: new Map<string, number>(),
        }),
    rampMeasureOn || bankDepositsOn || householdSpendingPowerOn(input.env)
      ? basis.then(({ rates, countryCurrency }) =>
          loadLiveHouseholdWalletCashAnchorByCountry(db, {
            worldEpoch,
            turn,
            rates,
            budgetCountries: new Set(countryCurrency.keys()),
          })
        )
      : Promise.resolve(undefined),
    wideEconomyOn
      ? producerWideEconomyBaselineCollection<{ _id: string } & WideEconomyBaseline>(db).findOne(
          { _id: worldEpoch },
          { projection: { units: 1, realGdp: 1, countryOfState: 1, weight: 1 } }
        )
      : Promise.resolve(null),
    (input.env.publicTransitStage ?? 0) >= 1
      ? prefetchPublicTransitReads(db, worldEpoch, turn)
      : undefined,
  ] as const;
  const treasury =
    (input.env.fiscalScaleStage ?? 0) >= FISCAL_SCALE_STAGE.TAX_AND_SPEND
      ? cashReady.then(() => loadTreasuryFundingBudgets(db, turn))
      : null;
  const prepareReads = prepareFundedProducerReads(db, input, basis, opening);
  const reads = {
    prepareReads,
    opening,
    householdSource,
    poolsAndBanks,
    liveWallet,
    wideBaseline,
    transit,
    treasury,
  };
  void Promise.allSettled([
    basis,
    cashReady,
    ...Object.values(reads),
    ...Object.values(prepareReads),
  ]);
  return reads;
}

export function prepareFundedProducerReads(
  db: Db,
  input: FundedReadInput,
  basis: Promise<ReturnType<typeof fundedProducerReadBasis>>,
  opening: Promise<number>
) {
  const { worldEpoch, turn } = input;
  const rampMeasureOn = demandScaleRampMeasureOn(input.env);
  const wideEconomyOn = (input.env.wideEconomyStage ?? 0) >= 1;
  // Plan admissions from the site read. Commit them only on a fresh market path.
  const entrantCandidates = input.entrantSites?.then((sites) =>
    sites ? findEntrantCandidates(sites, worldEpoch, turn) : undefined
  );
  void entrantCandidates?.catch(() => undefined);
  return {
    async admitEntrants(sites: Parameters<typeof admitNewProducerEntrants>[1]) {
      const [, candidates] = await Promise.all([opening, entrantCandidates]);
      return admitNewProducerEntrants(db, sites, worldEpoch, turn, candidates);
    },
    background: basis.then(({ countryCurrency, rates }) =>
      loadBackgroundTraders(db, {
        worldEpoch,
        budgetCurrency: (countryId) => countryCurrency.get(countryId),
        rates,
      })
    ),
    publicCarryIn:
      (input.env.publicCarryShare ?? 0) > 0
        ? Promise.all([opening, basis]).then(([openingTurn, { countryCurrency, rateOf }]) =>
            readPublicCarryIn(
              db,
              worldEpoch,
              openingTurn,
              [...countryCurrency.keys()],
              (countryId) =>
                producerWalletId(worldEpoch, {
                  kind: "publicBuyer",
                  countryId,
                  currency: countryCurrency.get(countryId)!,
                }),
              (countryId) => rateOf(countryCurrency.get(countryId))
            )
          )
        : Promise.resolve(undefined),
    lastOutcome: opening.then((openingTurn) =>
      producerMarketOutcomesCollection<{
        _id: string;
        clearingPrices?: Record<string, number>;
        laneClearingPrices?: Record<string, number>;
        lanePostureAnchors?: Record<string, number>;
        bookPressure?: Record<string, number>;
        books?: FundedCountryBookRow[];
      }>(db).findOne(
        { _id: `${worldEpoch}:${openingTurn}` },
        {
          projection: {
            clearingPrices: 1,
            laneClearingPrices: 1,
            lanePostureAnchors: 1,
            bookPressure: 1,
            ...(rampMeasureOn
              ? { books: 1 }
              : input.preset === "2027-default" && openingTurn === turn - 1
                ? {
                    books: {
                      $filter: {
                        input: { $ifNull: ["$books", []] },
                        as: "book",
                        cond: { $eq: ["$$book.commodity", "freight"] },
                      },
                    },
                  }
                : {}),
          },
        }
      )
    ),
    wideEconomyHistory: wideEconomyOn
      ? opening.then((openingTurn) =>
          producerMarketOutcomesCollection<{
            _id: string;
            wideShortage?: Record<string, number>;
            wideSurplus?: Record<string, number>;
          }>(db)
            .find(
              {
                _id: {
                  $in: Array.from(
                    { length: Math.max(WIDE_ECONOMY_SHORT_TURNS, WIDE_ECONOMY_SURPLUS_TURNS) },
                    (_, i) => `${worldEpoch}:${openingTurn - i}`
                  ),
                },
              },
              { projection: { wideShortage: 1, wideSurplus: 1 } }
            )
            .toArray()
        )
      : Promise.resolve([]),
  };
}

function findEntrantCandidates(sites: FundedEntrantSites, worldEpoch: string, turn: number) {
  const corpIds = new Set(sites.corporations.map((corp) => sectorIdHex(corp._id)));
  const sectors = sites.allSectors.filter(
    (sector) =>
      (!sector.producerCapacity || !sector.producerInventory) &&
      corpIds.has(sectorIdHex(sector.corporationId)) &&
      newEntrantProducerBooks(sector, "sector", worldEpoch, turn - 1)
  );
  const corporations = sites.corporations.filter(
    (corp) =>
      !corp.producerPayables && newEntrantProducerBooks(corp, "corporation", worldEpoch, turn - 1)
  );
  return { sectors, corporations };
}

/**
 * Corporations and sectors founded since the opening join the funded market
 * with empty producer books at the last settled turn. Anything carrying legacy
 * stock or arrears is left alone, so preparation still fails closed on it.
 */
async function admitNewProducerEntrants(
  db: Db,
  lookups: Pick<CorporationLookups, "corporations" | "sectorsByCorp">,
  worldEpoch: string,
  turn: number,
  candidates?: ReturnType<typeof findEntrantCandidates>
): Promise<void> {
  const corpOps: AnyBulkWriteOperation<Corporation>[] = [];
  const sectorOps: AnyBulkWriteOperation<CorporateSector>[] = [];
  for (const corp of candidates?.corporations ?? lookups.corporations) {
    const sectors = lookups.sectorsByCorp.get(sectorIdHex(corp._id)) ?? [];
    if (sectors.length === 0) continue;
    const books = newEntrantProducerBooks(corp, "corporation", worldEpoch, turn - 1);
    if (books)
      corpOps.push({
        updateOne: {
          filter: { _id: corp._id, producerPayables: { $exists: false } },
          update: { $set: books },
        },
      });
  }
  const sectors =
    candidates?.sectors ??
    lookups.corporations.flatMap((corp) => lookups.sectorsByCorp.get(sectorIdHex(corp._id)) ?? []);
  for (const sector of sectors) {
    const opening = newEntrantProducerBooks(sector, "sector", worldEpoch, turn - 1);
    if (!opening || !("producerCapacity" in opening)) continue;
    Object.assign(sector, opening);
    sectorOps.push({
      updateOne: {
        filter: { _id: sector._id, producerCapacity: { $exists: false } },
        update: { $set: opening },
      },
    });
  }
  const writes = await Promise.allSettled([
    corpOps.length ? writeFundedTurnBatches(corporationsCollection(db), corpOps) : undefined,
    sectorOps.length
      ? writeFundedTurnBatches(corporateSectorsCollection(db), sectorOps)
      : undefined,
  ]);
  for (const write of writes) if (write.status === "rejected") throw write.reason;
}
