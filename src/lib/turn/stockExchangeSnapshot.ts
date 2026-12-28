import { decodeBondSnapshots, readSectorSnapshots } from "@/lib/db/sectorSnapshot";
import {
  settledFinancialDisplay,
  type SettledFinancialRow,
} from "@/lib/corporations/rules/settledFinancialDisplay";
import { prepareExchangeSnapshots } from "@/lib/stockExchange/prepareExchangeSnapshots";
/**
 * Generate pre-computed stock exchange snapshots for fast API responses.
 * Runs after corporation processing each turn, and on a five-minute cron between turns
 * so float and live quotes match intraday trades.
 */

import {
  splitAdjustedPriceChange,
  type RecordedSplit,
} from "@/lib/stockExchange/rules/priceChange";
import type { ShareTradeHistory } from "@/lib/db/types/shareTradeHistory";
import * as Sentry from "@sentry/nextjs";
import { findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
import { ObjectId, type Db } from "mongodb";

import type {
  Bond,
  Corporation,
  CorporateSector,
  State,
  StockExchangeSnapshot,
  StockExchangeListing,
} from "@/lib/db/types";
import { bondAccruesCoupon, perTurnCouponPayment } from "@/lib/constants/bonds";
import {
  imfFacilityPaymentAnchorPerTurn,
  anchorPerTurnToFinancialDaily,
} from "@/lib/imf/imfFacilityFinancials";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
  fxRateForSectorHostFromMap,
} from "@/lib/currency/corporationCapital";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { recordIntradayLevels } from "@/lib/stockExchange/intraday";
import {
  OPERATING_SECTOR_TYPE_LABELS,
  CEO_INITIAL_SHARES,
  computeAllMarginModifiers,
  getHomeLocationMarginBonus,
  getStateSectorSpecializationMarginBonus,
  TYPE_SWITCH_PENALTY_TURNS,
  MAX_DIVIDEND_RATE,
  type CorporationType,
} from "@/lib/constants/corporations";
import { getLegalStructureForCorp } from "@/lib/corporations/legalStructure";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { getSubsidyMarginModifier, getActiveSubsidies } from "@/lib/subsidies/subsidyEffects";
import { computeStateMetricMarginModifier } from "@/lib/corporations/sectorMetricMarginProfiles";
import { buildPoliticalBaseModifiers } from "@/lib/politicalLegislation/marginAdapter";

import { resolveGameYear } from "@/lib/era/era";
import { getPublicShareQuote, getRoundedPublicMarketCap } from "@/lib/corporations/marketQuote";
import { isTradableListing } from "@/lib/stockExchange/listingEligibility";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import type { CountryId } from "@/lib/constants/countries";
import {
  getExchangeForCountry,
  getExchangeNamesMap,
  getExchangesForPreset,
} from "@/lib/stockExchange/rules/exchangeRegistry";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { sectorEconomicRevenue } from "@/lib/corporations/sectorRevenueBasis";
import { corpLevelDailyCosts } from "./corpLevelDailyCosts";
import { TURNS_PER_YEAR, TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { readCorpEconomicAnchor, writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { STRATEGY_TRANSITION_TURNS } from "@/lib/constants/sectorStrategies";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";

import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";

import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { stockExchangeSnapshotsCollection } from "@/lib/db/repositories/stockExchangeSnapshots";
import { shareTradeHistoryCollection } from "@/lib/db/repositories/shareTradeHistory";

const EXCHANGE_NAMES: Record<string, string> = getExchangeNamesMap();

/** One corporationHistory row reduced to a 1h/24h/48h comparison slot. */
interface RawHistorySlot {
  financial?: SettledFinancialRow;
  turn: number;
  sharePrice: number;
  totalShares: number;
  createdAt?: Date;
}

/**
 * Generate stock exchange snapshots for all exchanges.
 * Should be called once per turn after corporation turn processing.
 * Uses effective profit margin (with all modifiers) and includes bond interest costs
 * to match the corporation page's income calculation.
 */
export async function generateStockExchangeSnapshots(
  currentTurn: number,
  db?: Db,
  settledHistoryReady?: Promise<unknown>
): Promise<void> {
  return Sentry.startSpan(
    { name: "turn.stockExchangeSnapshot", op: "turn.phase", attributes: { turn: currentTurn } },
    async () => {
      const prepared = await prepareExchangeSnapshots(currentTurn, db);
      if (prepared.kind === "early") return prepared.value;
      const {
        atOrBeforeBranch,
        loadCeoMap,
        corpIds,
        corporations,
        database,
        earliestBranch,
        now,
        turn1Ago,
        turn24Ago,
        turn48Ago,
      } = prepared.context;

      const sectorsCollection = corporateSectorsCollection(database);
      const historyCollection = corporationHistoryCollection(database);
      type HistorySlot = "h1" | "settled" | "h24" | "h48" | "earliest";
      type HistoryRow = { _id: ObjectId } & Partial<Record<HistorySlot, RawHistorySlot>>;
      const loadHistoryBranch = (slot: HistorySlot, branch: object[]) =>
        historyCollection
          .aggregate<HistoryRow>(
            [
              ...branch,
              {
                $project: {
                  _id: "$corporationId",
                  [slot]: {
                    turn: "$turn",
                    sharePrice: "$sharePrice",
                    totalShares: "$totalShares",
                    createdAt: "$createdAt",
                    ...(slot === "settled" ? { financial: "$financial" } : {}),
                  },
                },
              },
            ],
            { batchSize: 4_000 }
          )
          .toArray();
      const loadSettledHistory = () =>
        loadHistoryBranch("settled", atOrBeforeBranch("settled", currentTurn));
      interface PriceHistoryPoint {
        turn: number;
        price: number;
        timestamp?: number;
        totalShares?: number;
      }
      // Only the four history reads determine which fallback prices and
      // split records we need. Keep the interest publication barrier above
      // the fallback, but let both reads overlap the other snapshot inputs.
      const loadPriceHistory = async () => {
        const historySlotRows = await Promise.all([
          loadHistoryBranch("h1", atOrBeforeBranch("h1", turn1Ago)),
          settledHistoryReady ? settledHistoryReady.then(loadSettledHistory) : loadSettledHistory(),
          loadHistoryBranch("h24", atOrBeforeBranch("h24", turn24Ago)),
          loadHistoryBranch("h48", atOrBeforeBranch("h48", turn48Ago)),
        ]);
        const slotsByCorpId = new Map<string, HistoryRow>();
        const addHistoryRows = (rows: HistoryRow[]) => {
          for (const row of rows) {
            const id = row._id.toString();
            const slots = slotsByCorpId.get(id);
            if (slots) Object.assign(slots, row);
            else slotsByCorpId.set(id, { ...row });
          }
        };
        for (const rows of historySlotRows) addHistoryRows(rows);
        const fallbackCorpIds = corpIds.filter((id) => {
          const row = slotsByCorpId.get(id.toString());
          return !row?.h1 || !row.h24 || !row.h48;
        });
        const toPriceHistoryPoint = (
          point: RawHistorySlot | undefined
        ): PriceHistoryPoint | null => {
          if (!point || !Number.isFinite(point.sharePrice) || point.sharePrice <= 0) return null;
          return {
            turn: point.turn,
            price: point.sharePrice,
            timestamp: point.createdAt ? new Date(point.createdAt).getTime() : undefined,
            totalShares: point.totalShares,
          };
        };
        // A fallback row is at or after turn48Ago, so it cannot lower the
        // split-basis turn; compute that turn and start the split read while
        // the optional fallback read is still in flight.
        let oldestBasisTurn = turn48Ago;
        for (const corp of corporations) {
          const slots = slotsByCorpId.get(corp._id.toString());
          if (!slots) continue;
          for (const raw of [slots.h1, slots.h24, slots.h48]) {
            const point = toPriceHistoryPoint(raw);
            if (point?.turn != null) oldestBasisTurn = Math.min(oldestBasisTurn, point.turn);
          }
        }
        const fallbackRowsRead =
          fallbackCorpIds.length > 0
            ? loadHistoryBranch("earliest", earliestBranch(fallbackCorpIds))
            : Promise.resolve([] as HistoryRow[]);
        const splitRowsRead = shareTradeHistoryCollection(database)
          .find({
            corporationId: { $in: corpIds },
            kind: { $in: ["stock_split", "reverse_split"] },
            turn: { $gte: oldestBasisTurn, $lte: currentTurn },
            createdAt: { $lte: now },
          })
          .project<
            Pick<ShareTradeHistory, "corporationId" | "turn" | "createdAt" | "structureChange">
          >({
            corporationId: 1,
            turn: 1,
            createdAt: 1,
            "structureChange.oldTotalShares": 1,
            "structureChange.newTotalShares": 1,
          })
          .toArray();
        const [earliestRows, splitRows] = await Promise.all([fallbackRowsRead, splitRowsRead]);
        if (earliestRows.length > 0) addHistoryRows(earliestRows);
        const priceHistoryByCorpId = new Map<
          string,
          {
            h1: PriceHistoryPoint | null;
            h24: PriceHistoryPoint | null;
            h48: PriceHistoryPoint | null;
          }
        >();
        for (const corp of corporations) {
          const corpKey = corp._id.toString();
          const slots = slotsByCorpId.get(corpKey);
          if (!slots) continue;
          // A corporation with no row at or before a target has no row at or
          // before turn48Ago either, so every such slot falls back to the
          // corporation's earliest row. That is what the old in-pipeline history
          // array produced with $arrayElemAt("$history", -1): in that case the
          // array held only rows after the target, newest-first, so its last
          // element was the oldest row.
          priceHistoryByCorpId.set(corpKey, {
            h1: toPriceHistoryPoint(slots.h1 ?? slots.earliest),
            h24: toPriceHistoryPoint(slots.h24 ?? slots.earliest),
            h48: toPriceHistoryPoint(slots.h48 ?? slots.earliest),
          });
        }
        const splitsByCorp = new Map<string, RecordedSplit[]>();
        for (const row of splitRows) {
          if (!row.structureChange) continue;
          const key = row.corporationId.toString();
          const splits = splitsByCorp.get(key) ?? [];
          splits.push({
            turn: row.turn,
            timestamp: new Date(row.createdAt).getTime(),
            oldShares: row.structureChange.oldTotalShares,
            newShares: row.structureChange.newTotalShares,
          });
          splitsByCorp.set(key, splits);
        }
        return { slotsByCorpId, priceHistoryByCorpId, splitsByCorp };
      };
      const bailoutCorps = corporations.filter((corp) => corp.imfBailoutActive === true);
      const [
        allSectors,
        { slotsByCorpId, priceHistoryByCorpId, splitsByCorp },
        ceoMap,
        allStateMetrics,
        allStates,
        allSubsidies,
        allFederalBudgets,
        allStateBudgetsForTax,
        politicalDocs,
        allBonds,
        eraGameState,
        fxByCurrencySnapshot,
        privateCorpRows,
        bailoutIncomeRows,
      ] = await Promise.all([
        readSectorSnapshots(
          sectorsCollection.find<Buffer>(
            { corporationId: { $in: corpIds } },
            {
              batchSize: 10_000,
              // Snapshot valuation reads the sector income inputs and margin
              // selectors below, not plant queues or turn telemetry. Keeping
              // this explicit prevents the exchange refresh from decoding the
              // full sector document for every public listing.
              raw: true,
              projection: {
                corporationId: 1,
                countryId: 1,
                stateId: 1,
                sectorType: 1,
                revenue: 1,
                realizedRevenue: 1,
                currentGrowthCost: 1,
                profitMargin: 1,
                targetGrowthRate: 1,
                strategyId: 1,
                transitionFromStrategyId: 1,
                transitionStartTurn: 1,
                negativeProductionSustainedTurns: 1,
                productionPolicyLevel: 1,
              },
            }
          )
        ),
        loadPriceHistory(),
        loadCeoMap(),
        findMergedRegionMetricsMany(database, {}, { projectFields: true }),
        statesCollection(database)
          .find({})
          .project<Pick<State, "_id" | "countryId" | "name" | "sectorSpecializations">>({
            countryId: 1,
            name: 1,
            sectorSpecializations: 1,
          })
          .toArray(),
        getActiveSubsidies(database),
        federalBudgetCollection(database)
          .find(
            {},
            {
              projection: {
                countryId: 1,
                "taxRates.domesticCorporateTax": 1,
                "taxRates.foreignCorporateTax": 1,
              },
            }
          )
          .toArray(),
        stateBudgetsCollection(database)
          .find(
            {},
            {
              projection: {
                _id: 1,
                "taxRates.domesticCorporateTax": 1,
                "taxRates.foreignCorporateTax": 1,
              },
            }
          )
          .toArray(),
        politicalMetricsCollection(database)
          .find({}, { projection: { values: 1 } })
          .toArray(),
        bondsCollection(database)
          .find<Buffer>(
            { matured: false },
            {
              batchSize: 8_000,
              raw: true,
              projection: {
                corporationId: 1,
                countryId: 1,
                currencyCode: 1,
                couponRate: 1,
                totalIssued: 1,
                defaulted: 1,
                "holders.corporationId": 1,
                "holders.units": 1,
              },
            }
          )
          .toArray()
          .then(decodeBondSnapshots),
        gameStateCollection<import("@/lib/db/types").GameState>(database).findOne(
          { _id: "current" },
          {
            projection: {
              currentYear: 1,
              currentTurn: 1,
              startingYear: 1,
              preset: 1,
            },
          }
        ),
        loadValuationFxRates(database),
        corporationsCollection(database)
          .aggregate<{ _id: string | null; count: number }>([
            { $match: { hiddenFromExchange: { $ne: true }, isPrivate: true } },
            { $group: { _id: "$countryId", count: { $sum: 1 } } },
          ])
          .toArray(),
        bailoutCorps.length > 0
          ? corporationHistoryCollection<{
              corporationId: ObjectId;
              income?: number;
            }>(database)
              .aggregate<{
                _id: ObjectId;
                income: number;
                currencyCode?: string;
                fxRateAtWrite?: number;
              }>([
                { $match: { corporationId: { $in: bailoutCorps.map((corp) => corp._id) } } },
                // Sort by group key first so the {corporationId, turn} index serves the pipeline as a DISTINCT_SCAN instead of walking the full history.
                { $sort: { corporationId: 1, turn: -1 } },
                {
                  $group: {
                    _id: "$corporationId",
                    income: { $first: "$income" },
                    currencyCode: { $first: "$currencyCode" },
                    fxRateAtWrite: { $first: "$fxRateAtWrite" },
                  },
                },
              ])
              .toArray()
          : Promise.resolve([]),
      ]);
      // The listing loop below visits every public corporation. Index sectors
      // once so it does not rescan the complete public-sector snapshot for
      // every listing (O(corporations × sectors)). Array insertion preserves
      // Mongo's cursor order within each corporation.
      const sectorsByCorpId = new Map<string, CorporateSector[]>();
      for (const sector of allSectors) {
        const corpKey = sector.corporationId.toString();
        const corpSectors = sectorsByCorpId.get(corpKey) ?? [];
        corpSectors.push(sector);
        sectorsByCorpId.set(corpKey, corpSectors);
      }

      // Build domestic/foreign rate lookups. Per-sector tax selects based on
      // corp.countryId === sector.countryId (domestic) vs. otherwise (foreign).
      const domesticFederalRateByCountry = new Map<string, number>();
      const foreignFederalRateByCountry = new Map<string, number>();
      for (const fb of allFederalBudgets) {
        if (!fb.countryId) continue;
        const dom = fb.taxRates?.domesticCorporateTax;
        if (typeof dom === "number") domesticFederalRateByCountry.set(fb.countryId, dom);
        const fgn = fb.taxRates?.foreignCorporateTax;
        if (typeof fgn === "number") foreignFederalRateByCountry.set(fb.countryId, fgn);
      }
      const domesticStateRateByStateId = new Map<string, number>();
      const foreignStateRateByStateId = new Map<string, number>();
      for (const sb of allStateBudgetsForTax) {
        const dom = sb.taxRates?.domesticCorporateTax;
        if (typeof dom === "number") domesticStateRateByStateId.set(sb._id, dom);
        const fgn = sb.taxRates?.foreignCorporateTax;
        if (typeof fgn === "number") foreignStateRateByStateId.set(sb._id, fgn);
      }

      const stateMetricsById = new Map(allStateMetrics.map((m) => [m._id.toString(), m]));
      const stateById = new Map(allStates.map((s) => [s._id, s]));
      const stateCountryMap = new Map(allStates.map((s) => [s._id, s.countryId]));

      const politicalBaseModifiersByState = new Map(
        politicalDocs.map((doc) => [String(doc._id), buildPoliticalBaseModifiers(doc.values)])
      );

      // Calculate revenue, income, and growth per corp using effective margin
      const revenueByCorpId = new Map<string, number>();
      const incomeByCorpId = new Map<string, number>();
      const growthByCorpId = new Map<string, { total: number; count: number }>();
      const bondInterestByCorpId = new Map<string, number>();
      // Apportioned corporate tax and bond coupon income per corp - used to compute net income
      // that matches the corporation page (which is the real-world net income definition).
      const corporateTaxByCorpId = new Map<string, number>();
      const bondCouponIncomeByCorpId = new Map<string, number>();
      // IMF facility flows per corp (daily, anchor units) - net income includes these on the corp
      // page, so including them here keeps stock-market and corp-page numbers aligned for the
      // handful of corps currently under IMF restructuring.
      const imfFacilityInterestPaidDailyByCorpId = new Map<string, number>();
      const imfFacilityInterestReceivedDailyByCorpId = new Map<string, number>();

      const bondsByCorpId = new Map<string, Bond[]>();
      for (const bond of allBonds) {
        if (!bond.corporationId) continue;
        const corpKey = bond.corporationId.toString();
        const corpBonds = bondsByCorpId.get(corpKey) ?? [];

        corpBonds.push(bond);
        bondsByCorpId.set(corpKey, corpBonds);
      }

      const eraYear = eraGameState ? resolveGameYear(eraGameState) : null;
      const flatMacroEcon = { inflationRate: 0, debtToGdpRatio: 0, surplusToGdpRatio: 0 };

      // Pre-compute coupon income per holder (daily) in ₳. A corp earns coupon income on
      // bonds where it appears in `bond.holders[].corporationId`, pro-rated by its held
      // units. `couponPerUnit × units × TURNS_PER_DAY` produces LOCAL (bond.currencyCode
      // per Task-18B); each bond's contribution is anchor-normalized at source so the
      // per-corp total is well-defined when a holder owns bonds denominated in multiple
      // currencies (pre-A17 this map silently summed mixed currencies). The consumer in
      // `buildListing` converts ₳ → the holder corp's liquidCurrencyCode before folding
      // it into the income expression. (A17)
      for (const bond of allBonds) {
        if (!bond.holders || bond.holders.length === 0) continue;
        // Defaulted bonds pay holders nothing (the bond turn skips them).
        if (!bondAccruesCoupon(bond)) continue;
        const bondCcy = (bond.currencyCode ??
          (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP
            ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
            : undefined)) as CurrencyCode | undefined;
        const bondFxRate = bondCcy ? (fxByCurrencySnapshot.get(bondCcy) ?? 1) : 1;
        const couponPerUnitLocal = perTurnCouponPayment(bond.couponRate, BOND_UNIT_FACE_VALUE);
        for (const h of bond.holders) {
          if (!h.corporationId) continue;
          const holderKey = h.corporationId.toString();
          const dailyLocal = couponPerUnitLocal * h.units * TURNS_PER_DAY;
          const dailyAnchor = corpCapitalToAnchor(dailyLocal, bondCcy, bondFxRate);
          bondCouponIncomeByCorpId.set(
            holderKey,
            (bondCouponIncomeByCorpId.get(holderKey) ?? 0) + dailyAnchor
          );
        }
      }

      // IMF facility cash flows (borrower payment out / lender receipts in). Only bailout corps
      // pay, only corps that own the bailout-facility pay-to corp receive. Income cap basis uses
      // the borrower's latest corporationHistory.income, matching the corporation API.
      if (bailoutCorps.length > 0) {
        const bailoutIncomeById = new Map(
          bailoutIncomeRows.map((r) => [
            r._id.toString(),
            typeof r.income === "number" &&
            (!r.currencyCode || (Number.isFinite(r.fxRateAtWrite) && r.fxRateAtWrite! > 0))
              ? r.income / (r.currencyCode ? r.fxRateAtWrite! : 1)
              : 0,
          ])
        );
        for (const bc of bailoutCorps) {
          const turnIncomeAnchor = bailoutIncomeById.get(bc._id.toString()) ?? 0;
          const paymentAnchor = imfFacilityPaymentAnchorPerTurn(bc, turnIncomeAnchor, "interest");
          const paymentDaily = anchorPerTurnToFinancialDaily(paymentAnchor);
          imfFacilityInterestPaidDailyByCorpId.set(bc._id.toString(), paymentDaily);
          // Receipts flow to the lender corp (imfBailoutImfCorporationId).
          const lenderId = bc.imfBailoutImfCorporationId;
          if (lenderId) {
            const lenderKey = lenderId.toString();
            imfFacilityInterestReceivedDailyByCorpId.set(
              lenderKey,
              (imfFacilityInterestReceivedDailyByCorpId.get(lenderKey) ?? 0) + paymentDaily
            );
          }
        }
      }

      for (const corp of corporations) {
        const corpKey = corp._id.toString();
        const corpSectors = sectorsByCorpId.get(corpKey) ?? [];
        const corpBonds = bondsByCorpId.get(corpKey) ?? [];
        if (slotsByCorpId.get(corpKey)?.settled?.financial) {
          const growth = corpSectors
            .map((sector) => sector.currentGrowthRate ?? sector.growthRate)
            .filter(Number.isFinite);
          growthByCorpId.set(corpKey, {
            total: growth.reduce((sum, value) => sum + value, 0),
            count: growth.length,
          });
          continue;
        }

        // The per-corp income statement below runs in the corp's home currency.
        // Sector economic fields are stored in each sector's HOST-state currency,
        // so restate them into the corp's currency (host → ₳ → corp) as we read
        // them; for domestic sectors this is identity.
        const corpCode = resolveCorpLiquidCurrencyCode(corp);
        const corpRate = fxRateForCorpFromMap(corp, fxByCurrencySnapshot);
        const sectorFieldToCorpCcy = (amount: number, sector: CorporateSector): number =>
          writeCorpEconomicLocal(
            readCorpEconomicAnchor(
              amount,
              resolveSectorHostCurrencyCode(sector, corp),
              fxRateForSectorHostFromMap(sector, corp, fxByCurrencySnapshot)
            ),
            corpCode,
            corpRate
          );

        let totalRevenue = 0;
        let totalIncome = 0;
        let totalGrowth = 0;
        let growthCount = 0;
        const subsidyModBySector = new Map<string, number>();
        // Per-sector profits for apportioned tax (matches corp-page math).
        // Keyed by sector _id, stored alongside revenue/country/state for later apportionment.
        const sectorProfitSamples: Array<{
          revenue: number;
          profit: number;
          countryId: string;
          stateId: string;
        }> = [];

        // Calculate daily interest cost from this corp's outstanding bonds. Each
        // bond's `(couponRate/100) × totalIssued` is LOCAL in `bond.currencyCode`
        // (Task-18B); for a corp whose `liquidCurrencyCode` matches its bonds'
        // denomination this is a safe single-currency sum, but if an admin HQ move
        // leaves the corp with legacy bonds in a different currency the raw sum
        // would mix units. Normalize per-bond to ₳, then convert ₳ → the corp's
        // own liquidCurrencyCode so the subtraction at line ~482 stays in one
        // unit with `totalIncome`.
        const annualInterestAnchor = corpBonds.reduce((sum, b) => {
          const bondCcy = (b.currencyCode ??
            (b.countryId && b.countryId in COUNTRY_CURRENCY_MAP
              ? COUNTRY_CURRENCY_MAP[b.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
              : undefined)) as CurrencyCode | undefined;
          const bondFxRate = bondCcy ? (fxByCurrencySnapshot.get(bondCcy) ?? 1) : 1;
          return (
            sum + corpCapitalToAnchor((b.couponRate / 100) * b.totalIssued, bondCcy, bondFxRate)
          );
        }, 0);
        const dailyInterestAnchor = annualInterestAnchor / (TURNS_PER_YEAR / TURNS_PER_DAY);
        const dailyInterestCost = anchorToCorpCapital(dailyInterestAnchor, corpCode, corpRate);
        bondInterestByCorpId.set(corpKey, dailyInterestCost);

        for (const sector of corpSectors) {
          const stateId = sector.stateId;
          const stateMetrics = stateMetricsById.get(stateId);
          const state = stateById.get(stateId);
          const sectorCountryId =
            sector.countryId ?? stateCountryMap.get(stateId) ?? corp.countryId;
          const corpCountryId = corp.countryId;

          // Restate the sector's stored (host-currency) fields into corp currency.
          // Realized, not nameplate: `sector.revenue` is the capacity figure,
          // `realizedRevenue` is what the sector actually earned after every
          // realization leg, and it is what the engine banks. Same basis the
          // corporation page, the credit model and the Discord cards already
          // use. See lib/corporations/sectorRevenueBasis.
          const sectorRevenue = sectorFieldToCorpCcy(sectorEconomicRevenue(sector), sector);
          const sectorGrowthCost = sectorFieldToCorpCcy(sector.currentGrowthCost, sector);

          if (!stateMetrics || !state) {
            // Fall back to raw margin if state data is missing
            totalRevenue += sectorRevenue;
            const maintenance = sectorRevenue * (1 - sector.profitMargin / 100);
            const profit = sectorRevenue - maintenance - sectorGrowthCost;
            totalIncome += profit;
            totalGrowth +=
              sector.currentGrowthRate ?? sector.growthRate ?? sector.targetGrowthRate ?? 0;
            growthCount++;
            sectorProfitSamples.push({
              revenue: sectorRevenue,
              profit,
              countryId: sectorCountryId,
              stateId,
            });
            continue;
          }

          // For now, use placeholder macro data - in production this would come from a dedicated collection
          const macroEcon = flatMacroEcon;

          // Calculate commodity modifiers (simplified - using global balances)
          const commodityMod = 0; // Would need full commodity balance calculation for accurate value

          // Calculate home location bonus
          const homeLocationBonus = getHomeLocationMarginBonus(
            stateId,
            corp.headquartersState,
            sectorCountryId,
            corpCountryId
          );
          const stateSectorSpecializationMod = getStateSectorSpecializationMarginBonus(
            state.sectorSpecializations,
            sector.sectorType
          );

          // Get subsidy margin modifier from all active subsidies, reusing the
          // result for sectors of this corporation with identical scope inputs.
          const subsidyKey = JSON.stringify([
            sector.sectorType,
            stateId,
            sector.strategyId ?? null,
            sectorCountryId,
          ]);
          let subsidyMod = subsidyModBySector.get(subsidyKey);
          if (subsidyMod === undefined) {
            subsidyMod = getSubsidyMarginModifier(
              allSubsidies,
              corp.headquartersState,
              sector.sectorType as CorporationType,
              stateId,
              sector.strategyId,
              sectorCountryId,
              corpCountryId
            );
            subsidyModBySector.set(subsidyKey, subsidyMod);
          }

          // Get tariff modifiers (simplified - would need tariff data)
          const foreignTariffMod = 0;
          const domesticTariffMod = 0;

          // Check type switch penalty
          const typeSwitchPenaltyActive =
            corp.typeSwitchTurn != null &&
            currentTurn - corp.typeSwitchTurn < TYPE_SWITCH_PENALTY_TURNS;
          const transitionProgress =
            sector.transitionFromStrategyId && sector.transitionStartTurn != null
              ? Math.min(
                  1,
                  Math.max(
                    0,
                    (currentTurn - sector.transitionStartTurn) / STRATEGY_TRANSITION_TURNS
                  )
                )
              : 0;
          const strategyTransitionMod = 0; // Snapshot keeps strategy transition margin neutral.
          const stateMetricMargin = computeStateMetricMarginModifier({
            sectorType: sector.sectorType,
            strategyId: sector.strategyId ?? "standard",
            transitionFromStrategyId: sector.transitionFromStrategyId,
            transitionProgress,
            stateMetrics,
            countryId: sectorCountryId,
            // Live year for the era existence gate; null while the flag is off.
            year: eraYear,
            // SP4 §4a: political margin overlay for playable regions.
            politicalBaseModifiers: politicalBaseModifiersByState.get(stateId) ?? null,
          });

          // Calculate effective margin using the same function as corp page.
          // marketSharePercent is passed as 0 because this snapshot does not build
          // a per-cell market-share lookup - same trade-off as
          // queries/corporationDetail.ts. The canonical dominance penalties are
          // applied in the turn loop (sectorCalculations.ts); this snapshot's
          // aggregate income/profit will slightly over-report for monopolists
          // until the lookup is wired in. negativeProductionSustainedTurns is
          // available directly on the sector and is passed through correctly.
          const mods = computeAllMarginModifiers(
            sector.sectorType as Corporation["type"],
            sector.profitMargin,
            {
              fullMetrics: stateMetrics,
              unemploymentRate: stateMetrics.economic?.unemploymentRate?.value ?? 5,
              gridReliability: stateMetrics.infrastructure?.powerGridReliability?.value ?? 50,
              corruptionIndex: stateMetrics.governance?.corruptionIndex?.value ?? 50,
              workforceSkill: stateMetrics.education?.workforceSkill?.value ?? 5,
              crimeRate: stateMetrics.publicSafety?.crimeRate?.value ?? 50,
              broadbandAccess: stateMetrics.infrastructure?.broadbandAccess?.value ?? 50,
              roadCondition: stateMetrics.infrastructure?.roadCondition?.value ?? 50,
              carbonEmissions: stateMetrics.environment?.carbonEmissions?.value ?? 50,
              costOfLiving: stateMetrics.economic?.costOfLiving?.value ?? 50,
            },
            commodityMod,
            homeLocationBonus,
            corp.type as Corporation["type"],
            corpSectors.length,
            macroEcon,
            corp.logisticsStrength ?? 0,
            corp.secondaryType,
            typeSwitchPenaltyActive,
            foreignTariffMod,
            domesticTariffMod,
            subsidyMod,
            strategyTransitionMod,
            stateSectorSpecializationMod,
            0,
            sector.negativeProductionSustainedTurns ?? 0,
            sector.productionPolicyLevel ?? 0,
            {
              total: stateMetricMargin.cappedTotal,
              legacyTotal: stateMetricMargin.legacyTotal,
              contributions: stateMetricMargin.contributions,
              headlineModifiers: stateMetricMargin.headlineModifiers,
            },
            isStateOwned(corp)
          );

          totalRevenue += sectorRevenue;
          const maintenance = sectorRevenue * (1 - mods.effective / 100);
          const profit = sectorRevenue - maintenance - sectorGrowthCost;
          totalIncome += profit;
          totalGrowth +=
            sector.currentGrowthRate ?? sector.growthRate ?? sector.targetGrowthRate ?? 0;
          growthCount++;
          sectorProfitSamples.push({
            revenue: sectorRevenue,
            profit,
            countryId: sectorCountryId,
            stateId,
          });
        }

        // Compute apportioned corporate tax matching the corp page formula:
        //   corpLevelCosts = marketing + logistics + R&D + CEO salary
        //   per sector: sectorNetIncome = profit − corpLevelCosts × revenueShare
        //   tax = max(0, sectorNetIncome) × (federalRate + stateRate) / 100
        // R&D was previously missing here, which overstated taxable income for
        // the 365 corps that carry one. See lib/turn/corpLevelDailyCosts for what
        // this deliberately still leaves out.
        const corpLevelCostsDaily = corpLevelDailyCosts(corp);
        let corpFederalTax = 0;
        let corpStateTax = 0;
        for (const s of sectorProfitSamples) {
          const revenueShare = totalRevenue > 0 ? s.revenue / totalRevenue : 0;
          const sectorNetIncome = s.profit - corpLevelCostsDaily * revenueShare;
          const taxable = Math.max(0, sectorNetIncome);
          if (taxable <= 0) continue;
          const isDomestic = corp.countryId === s.countryId;
          const fedRate = isDomestic
            ? (domesticFederalRateByCountry.get(s.countryId) ?? 0)
            : (foreignFederalRateByCountry.get(s.countryId) ?? 0);
          const stateRate = isDomestic
            ? (domesticStateRateByStateId.get(s.stateId) ?? 0)
            : (foreignStateRateByStateId.get(s.stateId) ?? 0);
          corpFederalTax += taxable * (fedRate / 100);
          corpStateTax += taxable * (stateRate / 100);
        }
        corporateTaxByCorpId.set(corpKey, corpFederalTax + corpStateTax);

        revenueByCorpId.set(corpKey, totalRevenue);
        // Include bond interest in income calculation to match corp page
        // Natcorps (government-owned) have bond interest covered by government subsidy
        const isNatcorp = !!corp.countryOwnerId;
        const incomeAfterBondInterest =
          totalIncome - dailyInterestCost + (isNatcorp ? dailyInterestCost : 0);
        incomeByCorpId.set(corpKey, incomeAfterBondInterest);
        growthByCorpId.set(corpKey, { total: totalGrowth, count: growthCount });
      }

      const corpNameById = new Map(corporations.map((corp) => [corp._id.toString(), corp.name]));

      const activePreset =
        typeof eraGameState?.preset === "string" ? eraGameState.preset : undefined;
      const presetExchanges = getExchangesForPreset(activePreset);
      const presetExchangeNames = getExchangeNamesMap(activePreset);

      function getExchange(corp: Corporation): string | null {
        // No fallback. A corp whose country has no configured venue gets null and
        // is filtered out of every per-venue snapshot below; it still appears in
        // `global`, which lists everything. The previous `?? "NYSE"` silently put
        // Soviet, East German and French state enterprises on the New York
        // exchange.
        return corp.countryId
          ? (getExchangeForCountry(corp.countryId, activePreset) ?? null)
          : null;
      }

      function buildListing(corp: Corporation): StockExchangeListing {
        const ceo = corp.ceoId && !corp.ceoVacant ? ceoMap.get(corp.ceoId.toString()) : undefined;
        const corpKey = corp._id.toString();
        const recorded = slotsByCorpId.get(corpKey)?.settled;
        const settled = recorded?.financial
          ? settledFinancialDisplay(
              recorded.financial,
              resolveCorpLiquidCurrencyCode(corp),
              fxRateForCorpFromMap(corp, fxByCurrencySnapshot)
            )
          : null;
        const totalRevenue = settled ? settled.revenue : (revenueByCorpId.get(corpKey) ?? 0);
        const sectorIncome = incomeByCorpId.get(corpKey) ?? 0;
        // Net income matches the corporation page and real-world income-statement bottom line:
        //   operating income − corporate tax + bond coupon income (− bond interest, already
        //   baked into sectorIncome via incomeByCorpId) − IMF facility payment + IMF receipts.
        const corporateTax = corporateTaxByCorpId.get(corpKey) ?? 0;
        // Coupon-income accumulator stores ₳ (A17); convert into this corp's
        // `liquidCurrencyCode` to match `sectorIncome`, the budgets, and
        // `corporateTax` before adding into the income expression.
        const bondCouponIncomeAnchor = bondCouponIncomeByCorpId.get(corpKey) ?? 0;
        const bondCouponIncome = anchorToCorpCapital(
          bondCouponIncomeAnchor,
          resolveCorpLiquidCurrencyCode(corp),
          fxRateForCorpFromMap(corp, fxByCurrencySnapshot)
        );
        const imfFacilityInterestPaidDaily = imfFacilityInterestPaidDailyByCorpId.get(corpKey) ?? 0;
        const imfFacilityInterestReceivedDaily =
          imfFacilityInterestReceivedDailyByCorpId.get(corpKey) ?? 0;
        // Same corp-level cost base the tax apportionment above uses, so the two
        // cannot drift apart. It re-listed three of these lines by hand before,
        // and omitted R&D from both.
        const incomePreDividends =
          sectorIncome -
          corpLevelDailyCosts(corp) -
          corporateTax +
          bondCouponIncome -
          imfFacilityInterestPaidDaily +
          imfFacilityInterestReceivedDaily;
        // Subtract the effective dividend payout so the stock-list "Income" column
        // matches the corp page hero (both post-distribution). Mirrors the turn loop's
        // effective rate (sectorCalculations.ts:735-745): honors the legal-structure
        // minimum even when corp.dividendRate is 0. Tolerate corps without a
        // resolvable legal structure (legacy / test fixtures) by falling back to the
        // CEO-set rate only.
        const dividendRateClamped = Math.min(corp.dividendRate ?? 0, MAX_DIVIDEND_RATE);
        let legalMinDividendPct = 0;
        try {
          const corpLegalStructure = getLegalStructureForCorp(corp);
          legalMinDividendPct = (corpLegalStructure.minimumDividendRate ?? 0) * 100;
        } catch {
          legalMinDividendPct = 0;
        }
        const snapshotEffectiveDividendRate =
          incomePreDividends > 0 ? Math.max(dividendRateClamped, legalMinDividendPct) : 0;
        const snapshotDividendDistribution =
          snapshotEffectiveDividendRate > 0 && incomePreDividends > 0
            ? Math.min(
                incomePreDividends * (snapshotEffectiveDividendRate / 100),
                incomePreDividends
              )
            : 0;
        const income = settled ? settled.income : incomePreDividends - snapshotDividendDistribution;
        const sharePrice = getPublicShareQuote(corp);
        const totalShares = corp.totalShares ?? CEO_INITIAL_SHARES;
        const marketCap = getRoundedPublicMarketCap(corp, totalShares);
        const isNatcorp = !!corp.countryOwnerId;
        const isNpp = corp.ceoType === "npp";
        const controlling = getControllingCorporateParent(corp);
        const subsidiaryParentName = controlling
          ? corpNameById.get(controlling.corporationId.toString())
          : undefined;

        const calcSplitAdjustedPriceChange = (
          historyPoint: PriceHistoryPoint | null | undefined
        ): number => {
          if (!Number.isFinite(totalShares) || totalShares <= 0 || historyPoint?.totalShares === 0)
            return 0;
          return splitAdjustedPriceChange(
            sharePrice,
            historyPoint,
            splitsByCorp.get(corp._id.toString()) ?? []
          );
        };

        const history = priceHistoryByCorpId.get(corpKey);
        const priceChange1h = calcSplitAdjustedPriceChange(history?.h1);
        const priceChange24h = calcSplitAdjustedPriceChange(history?.h24);
        const priceChange48h = calcSplitAdjustedPriceChange(history?.h48);

        // Currency mirrors: display values render in the corp's liquidCurrencyCode
        // (UI passes the code to formatAmount so wallet preference still drives
        // rendering); anchor siblings sort + aggregate safely across corps with
        // different currencies. marketCapAnchor derives from the display
        // marketCap (the authoritative value from getRoundedPublicMarketCap) so a
        // test or consumer that overrides the market-cap quote stays consistent.
        const fx = currencyByCorpId.get(corpKey);
        const code = fx?.code;
        const rate = fx?.rate ?? 1;
        const sharePriceAnchor = readCorpEconomicAnchor(sharePrice, code, rate);
        const marketCapAnchor = Math.round(readCorpEconomicAnchor(marketCap, code, rate));
        const totalRevenueAnchor =
          totalRevenue == null
            ? null
            : Math.round(readCorpEconomicAnchor(totalRevenue, code, rate));
        const incomeAnchor =
          income == null ? null : Math.round(readCorpEconomicAnchor(income, code, rate));

        return {
          _id: corp._id,
          sequentialId: corp.sequentialId ?? 0,
          name: corp.name,
          ...(corp.tickerSymbol ? { tickerSymbol: corp.tickerSymbol } : {}),
          type: corp.type,
          typeLabel: OPERATING_SECTOR_TYPE_LABELS[corp.type],
          headquartersState: corp.headquartersState,
          headquartersStateName:
            stateById.get(corp.headquartersState)?.name ?? corp.headquartersState,
          logoUrl: isNatcorp
            ? (COUNTRY_CONFIGS[corp.countryOwnerId as CountryId]?.heroImage ?? corp.logoUrl)
            : corp.logoUrl,
          brandColor: corp.brandColor,
          dividendRate:
            typeof corp.dividendRate === "number" ? Math.round(corp.dividendRate * 100) / 100 : 0,
          sharePrice,
          totalShares,
          marketCap,
          totalRevenue: totalRevenue == null ? null : Math.round(totalRevenue),
          income: income == null ? null : Math.round(income),
          incomeBasis: recorded?.financial
            ? settled?.income == null
              ? "unavailable"
              : "settled"
            : "estimate",
          ...(recorded?.financial ? { incomeTurn: recorded.turn } : {}),
          liquidCurrencyCode: code ?? null,
          sharePriceAnchor,
          marketCapAnchor,
          totalRevenueAnchor,
          incomeAnchor,
          isNpp,
          ...(corp.ceoType ? { ceoType: corp.ceoType } : {}),
          ...(isNatcorp && corp.countryOwnerId ? { countryOwnerId: corp.countryOwnerId } : {}),
          priceChange1h,
          priceChange24h,
          priceChange48h,
          avgSectorGrowth: (() => {
            const g = growthByCorpId.get(corp._id.toString());
            return g && g.count > 0 ? Math.round((g.total / g.count) * 100) / 100 : 0;
          })(),
          publicFloat: corp.publicFloat ?? 0,
          exchange: getExchange(corp),
          // Canonical tradability: zero-share or zero-float rows stay visible but leave all tradable denominators and numerators.
          isTradable: isTradableListing({
            totalShares,
            publicFloat: corp.publicFloat ?? 0,
          }),
          isNatcorp,
          isSubsidiary: controlling != null,
          subsidiaryParentName,
          ceo: ceo
            ? { name: ceo.name, avatarUrl: ceo.avatarUrl, sequentialId: ceo.sequentialId }
            : null,
        };
      }

      const fxByCurrency = fxByCurrencySnapshot;
      const currencyByCorpId = new Map<string, { code: CurrencyCode | undefined; rate: number }>();
      for (const corp of corporations) {
        currencyByCorpId.set(corp._id.toString(), {
          code: resolveCorpLiquidCurrencyCode(corp),
          rate: fxRateForCorpFromMap(corp, fxByCurrency),
        });
      }

      // Build listings for each exchange. Sort by the anchor mirror so a UK corp
      // with marketCap in GBP doesn't get ranked purely on denomination against a
      // US corp in USD - the anchor sibling gives a meaningful cross-corp order.
      const allListings = corporations.map(buildListing);
      // Player corps rank above NPP corps regardless of size (NPP corps are
      // negligible flavor, t834); within each group, sort by market-cap anchor so a
      // GBP corp isn't ranked against a USD corp purely on denomination.
      allListings.sort((a, b) => {
        if (!!a.isNpp !== !!b.isNpp) return a.isNpp ? 1 : -1;
        return (b.marketCapAnchor ?? b.marketCap) - (a.marketCapAnchor ?? a.marketCap);
      });

      // Count privately-held corps (founded but never IPO'd, or since taken
      // private) so the UI can explain absences instead of looking broken -
      // players see every founding announced on the wire ticker regardless of
      // privacy, then land on an exchange that only lists public corps.
      const privateCorpCountByExchange = new Map<string, number>();
      let totalPrivateCorpCount = 0;
      for (const row of privateCorpRows) {
        totalPrivateCorpCount += row.count;
        const exchangeName = row._id ? getExchangeForCountry(row._id, activePreset) : undefined;
        if (exchangeName) {
          privateCorpCountByExchange.set(
            exchangeName,
            (privateCorpCountByExchange.get(exchangeName) ?? 0) + row.count
          );
        }
      }

      // Build per-exchange snapshots dynamically from registry for the active preset.
      const snapshots: StockExchangeSnapshot[] = presetExchanges.map((ex) => ({
        _id: ex.apiKey,
        turn: currentTurn,
        exchangeName: ex.exchangeName,
        listings: allListings.filter((l) => l.exchange === ex.exchangeName),
        unlistedPrivateCount: privateCorpCountByExchange.get(ex.exchangeName) ?? 0,
        createdAt: now,
      }));
      // Add global snapshot
      snapshots.push({
        _id: "global",
        turn: currentTurn,
        exchangeName: presetExchangeNames.global ?? EXCHANGE_NAMES.global ?? "Global Markets",
        listings: allListings,
        unlistedPrivateCount: totalPrivateCorpCount,
        createdAt: now,
      });

      // Vital signs reads these snapshots as soon as the phase finishes.
      const writes = await Promise.allSettled([
        stockExchangeSnapshotsCollection(database).bulkWrite(
          snapshots.map((snapshot) => ({
            updateOne: {
              filter: { _id: snapshot._id },
              update: { $set: snapshot },
              upsert: true,
            },
          })),
          { ordered: false }
        ),
        recordIntradayLevels(
          database,
          currentTurn,
          [
            ...snapshots.map((snapshot) => ({
              exchange: snapshot._id,
              marketCap: snapshot.listings.reduce(
                (sum, l) => sum + (l.marketCapAnchor ?? l.marketCap),
                0
              ),
            })),
            ...Object.keys(OPERATING_SECTOR_TYPE_LABELS).map((type) => ({
              exchange: `sector:${type}`,
              marketCap: allListings
                .filter((l) => l.type === type)
                .reduce((sum, l) => sum + (l.marketCapAnchor ?? l.marketCap), 0),
            })),
          ],
          now
        ),
      ]);
      for (const write of writes) {
        if (write.status === "rejected") throw write.reason;
      }
    }
  );
}

// Re-exported from their new home so existing import paths keep working
// (turnPhaseRegistry, admin debug route, tests import these from this module).
export {
  generateInvestorRankingSnapshot,
  generateWealthListSnapshots,
} from "./investorWealthSnapshots";
