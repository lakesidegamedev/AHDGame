import { withSessionDb } from "@/lib/db/sessionDb";
import { assertTransactionSupportAtBoot } from "@/lib/db/transactionSupport";
import { createHash } from "node:crypto";
import { logger } from "@/lib/observability/logger";
import { ObjectId, type Db, type AnyBulkWriteOperation } from "mongodb";
import type { LedgerEntry } from "@/lib/ledger/types";
import { applyMoneyMove, resumeMoneyMove, type MoneyMove } from "@/lib/banking/moneyMove";
import {
  householdOpeningAlreadyApplied,
  reconcileAppliedFunding,
  recoverFloatPayoutMoves,
} from "./fundingRetryReconcile";
import { producerMoveLedgerLegs } from "@/lib/market/producerMarket/liveFundingRules";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";

import { resumeFundedProducerTurn, snapshotFundedHost } from "./fundedProducerRecovery";
import { reconcileExcludedEntrants } from "./reconcileExcludedEntrants";
import { settleFundedProducerTurn } from "@/lib/turn/corporation/settleFundedProducerTurn";
/**
 * The live funded producer turn.
 *
 * Runs only when `resolveProducerPath` selects the funded path, before the
 * legacy per-sector pass. In order:
 * 1. build this turn's funded demand with the same builder the shadow uses;
 * 2. create missing wallets, mint each public buyer's funding (the plant share
 *    of the outlay the treasury already spends), and on the first funded turn
 *    only the owner-approved household opening cash;
 * 3. settle the market (cash, stock, payables and receipts, idempotent per turn);
 * 4. book the close: AI profit (60%) and operating income to households, state
 *    remittances to the treasury, unspent public funding burned.
 *
 * Returns each sector's settled receipt so the legacy pass can take revenue and
 * margin from it, and the producer profit per corporation the settlement paid.
 */

import { FISCAL_SCALE_STAGE, treasuryPublicFunding } from "@/lib/budget/rules/fiscalScale";
import { loadTreasuryFundingBudgets } from "./fundedTreasuryBudgets";
import type { CorporateSector, Corporation } from "@/lib/db/types/corporation";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { resolveSectorHostCurrencyCode } from "@/lib/currency/corporationCapital";
import { HOUSEHOLD_OPENING_TURNS } from "@/lib/market/producerMarket/householdOpeningRules";
import {
  distributeProfits,
  type ProfitOwnerKind,
} from "@/lib/market/producerMarket/profitDistributionRules";
import {
  backgroundFundingMoves,
  floatPoolToHouseholdMoves,
  householdOpeningMoves,
  householdTransferMoves,
  newHouseholdIncomeMoves,
  NEW_HOUSEHOLD_INCOME_KIND,
  HOUSEHOLD_SPENDING_POWER_KIND,
  PRODUCER_ACCOUNTS,
  investmentFundingMoves,
  batchProducerMoves,
  publicFundingMoves,
  treasuryPublicFundingMoves,
  type CloseParty,
  type CloseTransfer,
} from "@/lib/market/producerMarket/liveFundingRules";
import { planStatePublicFundingMoves } from "./publicTransitDemand";
import type { ProducerSectorSettlement } from "@/lib/db/types/producerEconomy";
import type { FundedReceipt } from "@/lib/market/producerMarket/fundedSectorRules";
import type { FundedCountryBookRow } from "@/lib/market/producerMarket/fundedBookRules";
import { fundedFreightGaps } from "@/lib/market/producerMarket/fundedFreightDispatchRules";

import {
  inTransitionWindow,
  TRANSITION_WINDOW_TURNS,
  transitionSupport,
} from "@/lib/market/producerMarket/transitionRules";
import {
  DECOMMISSION_GRANT_DEFAULT_SHARE,
  decommissionGrant,
  idleRetireActive,
  idleRetireSectorShare,
} from "@/lib/market/producerMarket/idleRetirementRules";

import type { ShadowCarryState } from "@/lib/market/producerMarket/shadowCarryRules";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";

import type { CorporationLookups } from "./types";
import { buildProducerTurnDemand } from "./producerTurnDemand";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import type { SettlementClose } from "@/lib/market/producerMarket/settlement";
import { tariffCollectorScopes, collectionsAtClose, plantLevies } from "./fundedTariffs";
import type { EconomyResult } from "@/lib/market/producerMarket/settlement";
import type { ProducerTradeReceipt } from "@/lib/market/producerMarket/producerQuotes";
import {
  POSTURE_ANCHOR_SEED_TURNS,
  seedPostureAnchors,
} from "@/lib/market/producerMarket/postureAnchorRules";
import { NO_PHYSICAL_CAPACITY } from "./producerSectorPlan";
import {
  capCarry,
  carryLineKey,
  carryTotal,
  nextLineCarry,
  publicOrderId,
  type LineCarry,
} from "@/lib/market/producerMarket/publicCarryRules";
import { withHeldCarry } from "@/lib/market/rules/publicCarryRelease";

import { procurementSpill } from "@/lib/market/producerMarket/procurementSpillRules";

import { newEntrantProducerBooks } from "@/lib/market/producerMarket/openingState";
import { PRODUCER_CATCH_UP_TURNS } from "@/lib/market/producerMarket/capacityRules";
import type { ProducerOpeningMarker } from "@/lib/market/producerMarket/liveMode";
import { advanceStateRuns } from "./stateRunAdvance";
import { backgroundFundingByAccount } from "@/lib/market/producerMarket/backgroundTradeRules";

import { loadBackgroundTraders } from "./backgroundTraders";
import {
  createProducerWallets,
  producerWalletId,
  type ProducerWalletScope,
} from "./producerMarketPhase";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import { producerHouseholdSourceCollection } from "@/lib/db/repositories/producerHouseholdSource";
import { producerPublicCarryCollection } from "@/lib/db/repositories/producerPublicCarry";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";
import { producerWideEconomyBaselineCollection } from "@/lib/db/repositories/producerWideEconomyBaseline";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getBankId } from "@/lib/centralBank/helpers";
import { loadConsumerEconomyPoolsAndBanks } from "./consumerEconomyTurnHelpers";
import {
  quoteFundedHouseholdBankMoves,
  settleHouseholdBankMoves,
} from "./settleHouseholdBankMoves";
import {
  WIDE_ECONOMY_BASELINE_TURNS,
  WIDE_ECONOMY_SHORT_TURNS,
  WIDE_ECONOMY_SURPLUS_TURNS,
  type WideEconomyBaseline,
  type WideEconomyMarketRow,
} from "@/lib/market/producerMarket/wideEconomyRules";

/** Owner decision 2026-10-18: households open with about 3 turns of wages. */
export const HOUSEHOLD_OPENING_APPROVAL = "owner 2026-10-18: household opening cash about 3 turns";

export interface FundedProducerTurnResult {
  advertisingProducts: Map<string, import("@/lib/politicalMedia/market").FundedAdvertisingProduct>;
  /** Frozen market-planning and ownership warnings for the turn log. */
  turnWarnings?: string[];
  receiptsBySectorId: Map<string, FundedReceipt>;
  deferredDistributions?: Map<
    string,
    NonNullable<import("./types").CorpSnapshot["deferredProducerDistributions"]>
  >;
  /** Anchor per turn, by corporation id. */
  settledProfitByCorp: Map<string, number>;
  /** Staffed headcount of each plant at its funded run; plants with no plan are absent. */
  headcountBySectorId: ReadonlyMap<string, { desiredWorkers: number; workers: number }>;
  /** The settled trades, for contract settlement later in the turn. */
  tradeReceipt?: ProducerTradeReceipt;
}

export { producerStageEnv } from "./producerStageEnv";

/** The funded receipt a sector's settlement publishes to its own accounts. */
export function fundedReceiptOf(
  r: Pick<
    ProducerSectorSettlement,
    | "revenue"
    | "profit"
    | "producedUnits"
    | "soldUnits"
    | "unsoldProductionCost"
    | "internalSupplyIncome"
    | "internalSupplyCharge"
    | "valuationCredit"
    | "valuationCharge"
  > &
    Partial<
      Pick<
        ProducerSectorSettlement,
        | "inputsConsumed"
        | "labourPaid"
        | "labourArrears"
        | "otherOperatingPaid"
        | "otherOperatingArrears"
        | "store"
      >
    > & { turn?: number },
  transitionSupport: number
): FundedReceipt {
  return {
    ...(r.turn != null ? { turn: r.turn } : {}),
    revenue: r.revenue,
    profit: r.profit,
    producedUnits: r.producedUnits,
    soldUnits: r.soldUnits,
    unsoldProductionCost: r.unsoldProductionCost ?? 0,
    transitionSupport,
    inputsConsumed: r.inputsConsumed ?? 0,
    labour: (r.labourPaid ?? 0) + (r.labourArrears ?? 0),
    siteOperating: (r.otherOperatingPaid ?? 0) + (r.otherOperatingArrears ?? 0),
    ...(r.store && r.store.goodsBoughtWholesale > 0
      ? { storeGoodsResold: r.store.goodsBoughtWholesale }
      : {}),
    // Priced own-site deliveries: without these the sector accounts show no charge or income.
    ...(r.internalSupplyIncome ? { internalSupplyIncome: r.internalSupplyIncome } : {}),
    ...(r.internalSupplyCharge ? { internalSupplyCharge: r.internalSupplyCharge } : {}),
    // Valuation only (fundedValuationOwnSiteCreditStage): never shown on a site's accounts.
    ...(r.valuationCredit ? { valuationCredit: r.valuationCredit } : {}),
    ...(r.valuationCharge ? { valuationCharge: r.valuationCharge } : {}),
  };
}

/**
 * The last settled funded producer turn this turn opens from. Normally the
 * previous turn; when a turn's economy step failed before freezing, an earlier
 * one, and the missed turns produce nothing. A frozen but unsettled turn, or a
 * gap longer than PRODUCER_CATCH_UP_TURNS, stops the turn instead.
 */
export async function readProducerOpeningTurn(
  db: Db,
  worldEpoch: string,
  turn: number
): Promise<number> {
  const last = await producerEconomyTurnsCollection<{ _id: string; turn: number; status: string }>(
    db
  )
    .find({ worldEpoch, turn: { $lt: turn } }, { projection: { turn: 1, status: 1 } })
    .sort({ turn: -1 })
    .limit(1)
    .next();
  // No funded turn yet: resume from the stored opening conversion. A world
  // switched to the funded market retroactively can be several turns past it.
  if (!last) return readStoredOpeningTurn(db, worldEpoch, turn);
  if (last.status !== "settled")
    throw new Error(`Funded producer turn ${last.turn} was frozen but never settled`);
  if (turn - 1 - last.turn > PRODUCER_CATCH_UP_TURNS)
    throw new Error(
      `Funded producer market last settled turn ${last.turn}, more than ${PRODUCER_CATCH_UP_TURNS} turns before turn ${turn}`
    );
  return last.turn;
}

/**
 * The opening generation a world's first funded turn resumes from, when no
 * funded turn has settled yet. The stored marker is authoritative: with no
 * funded records, the previous turn is only right when no opening exists.
 */
async function readStoredOpeningTurn(db: Db, worldEpoch: string, turn: number): Promise<number> {
  const state = await gameStateCollection<{ _id: string; producerOpening?: ProducerOpeningMarker }>(
    db
  ).findOne({ _id: "current" }, { projection: { producerOpening: 1 } });
  const opening = state?.producerOpening;
  if (!opening || opening.worldEpoch !== worldEpoch) return turn - 1;
  if (turn - 1 - opening.turn > PRODUCER_CATCH_UP_TURNS)
    throw new Error(
      `Funded producer market opening turn ${opening.turn} is more than ${PRODUCER_CATCH_UP_TURNS} turns before turn ${turn}`
    );
  return opening.turn;
}

/**
 * Last turn's kept public funding per country, capped at what each public
 * wallet really holds before this turn's funding lands, so a stale or partly
 * burned carry can never promise more than the wallet has.
 */
async function readPublicCarryIn(
  db: Db,
  worldEpoch: string,
  openingTurn: number,
  countryIds: readonly string[],
  walletOf: (countryId: string) => string,
  rateOfCountry: (countryId: string) => number
): Promise<Map<string, LineCarry>> {
  const doc = await producerPublicCarryCollection<{
    _id: string;
    byCountry?: Record<string, LineCarry>;
  }>(db).findOne({ _id: `${worldEpoch}:${openingTurn}` });
  const out = new Map<string, LineCarry>();
  if (!doc?.byCountry) return out;
  const wallets = await producerEconomyAccountsCollection<{ _id: string; cash: number }>(db)
    .find({ _id: { $in: countryIds.map(walletOf) } }, { projection: { cash: 1 } })
    .toArray();
  const cash = new Map(wallets.map((w) => [w._id, w.cash]));
  for (const countryId of countryIds) {
    const carry = doc.byCountry[countryId];
    if (!carry) continue;
    const held = cash.get(walletOf(countryId)) ?? 0;
    const capped = capCarry(carry, held > 0 ? held / rateOfCountry(countryId) : 0);
    if (carryTotal(capped) > 0) out.set(countryId, capped);
  }
  return out;
}

async function prepareRunFundedProducerTurn(
  db: Db,
  input: {
    turn: number;
    worldEpoch: string;
    lookups: CorporationLookups;
    env: ProducerPhysicalEnv;
    /** True when no funded turn has run for this world yet: seed household cash. */
    seedHouseholds: boolean;
    /** First funded turn of the world (opening turn + 1), for the transition window. */
    firstFundedTurn?: number;
    /** Hold private corporate receipts until Treasury withholding is settled. */
    withholdCorporateTax?: boolean;
  }
) {
  const { lookups, worldEpoch, turn } = input;
  const openingTurn = await readProducerOpeningTurn(db, worldEpoch, turn);
  const entrantOpeningTurns = await reconcileExcludedEntrants(
    db,
    lookups,
    worldEpoch,
    turn,
    openingTurn
  );
  await admitNewProducerEntrants(db, lookups, worldEpoch, turn);
  const rates = lookups.exchangeRatesByCurrency;
  const rateOf = (code: string | null | undefined) => {
    const r = code ? rates.get(code as CurrencyCode) : undefined;
    if (!r || !Number.isFinite(r) || r <= 0)
      throw new Error(`Funded producer turn requires an observed rate for ${code}`);
    return r;
  };

  // Public buyer wallet per country, in the country's budget currency.
  const countryCurrency = new Map<string, CurrencyCode>();
  const budgetIdByCountry = new Map<string, string>();
  for (const b of lookups.federalBudgets) {
    const code = resolveCountryCurrencyCode(b);
    if (code) countryCurrency.set(String(b.countryId), code as CurrencyCode);
    if (b.countryId) budgetIdByCountry.set(String(b.countryId), String(b._id));
  }
  const publicScope = (countryId: string): ProducerWalletScope => {
    const currency = countryCurrency.get(countryId);
    if (!currency) throw new Error(`No budget currency for ${countryId}`);
    return { kind: "publicBuyer", countryId, currency };
  };
  const publicWallet = (countryId: string) => producerWalletId(worldEpoch, publicScope(countryId));
  const statePublicScope = (countryId: string, stateId: string): ProducerWalletScope => ({
    ...publicScope(countryId),
    stateId,
  });
  const statePublicWallet = (countryId: string, stateId: string) =>
    producerWalletId(worldEpoch, statePublicScope(countryId, stateId));
  // Construction buyer wallet per country, same currency as its public buyer.
  const investmentScope = (countryId: string): ProducerWalletScope => ({
    ...publicScope(countryId),
    kind: "investmentBuyer",
  });
  const investmentWallet = (countryId: string) =>
    producerWalletId(worldEpoch, investmentScope(countryId));

  // Wider-economy buyer wallet per country, same currency as its public buyer.
  const wideEconomyScope = (countryId: string): ProducerWalletScope => ({
    ...publicScope(countryId),
    kind: "wideEconomy",
  });
  const wideEconomyWallet = (countryId: string) =>
    producerWalletId(worldEpoch, wideEconomyScope(countryId));

  // Background countries trade their macro economy in this market (#5702).
  // Empty, after one tier read, on every world without background countries.
  const background = await loadBackgroundTraders(db, {
    worldEpoch,
    budgetCurrency: (countryId) => countryCurrency.get(countryId),
    rates,
  });
  const traders = background.traders;

  const carryShare = input.env.publicCarryShare ?? 0;
  const spillShare = input.env.procurementSpillShare ?? 0;
  const publicCarryIn =
    carryShare > 0
      ? await readPublicCarryIn(
          db,
          worldEpoch,
          openingTurn,
          [...countryCurrency.keys()],
          publicWallet,
          (c) => rateOf(countryCurrency.get(c))
        )
      : undefined;
  const incomeFloor = input.env.householdIncomeFloor ?? 0;
  const consumerEconomyOn = (input.env.consumerEconomyStage ?? 0) >= 1;
  const stateBudgetsOn = consumerEconomyOn || (input.env.stateBudgetsStage ?? 0) >= 1;
  const bankDepositsOn = consumerEconomyOn || (input.env.householdBankDepositsStage ?? 0) >= 1;
  const floatIncomeOn = (input.env.floatIncomeStage ?? 0) >= 1;
  const externalConsumerOn = (input.env.externalConsumerStage ?? 0) >= 1;
  const consumerFeaturesOn =
    consumerEconomyOn || stateBudgetsOn || bankDepositsOn || floatIncomeOn || externalConsumerOn;
  const householdSourceDoc =
    incomeFloor > 0 || consumerFeaturesOn
      ? await producerHouseholdSourceCollection<{
          _id: string;
          shareByCountry?: Record<string, number>;
          baselineMacroIncomeByState?: Record<string, number>;
          floatDividendsBaselineByCurrency?: Record<string, number>;
          floatCouponsBaselineByCurrency?: Record<string, number>;
          householdBankDepositByState?: Record<string, number>;
        }>(db).findOne({ _id: worldEpoch })
      : null;
  const openingShareByCountry =
    incomeFloor > 0 || consumerFeaturesOn
      ? new Map(Object.entries(householdSourceDoc?.shareByCountry ?? {}))
      : undefined;
  const baselineMacroIncomeByState =
    consumerFeaturesOn && householdSourceDoc?.baselineMacroIncomeByState
      ? new Map(Object.entries(householdSourceDoc.baselineMacroIncomeByState))
      : undefined;
  const {
    equityPools,
    bondPools,
    centralBankExternalBroadMoneyByCountry,
    centralBankCashLocalById,
  } =
    floatIncomeOn || bankDepositsOn
      ? await loadConsumerEconomyPoolsAndBanks(db, countryCurrency, rateOf, {
          loadPools: floatIncomeOn,
          loadBanks: bankDepositsOn,
        })
      : {
          equityPools: [],
          bondPools: [],
          centralBankExternalBroadMoneyByCountry: new Map<string, number>(),
          centralBankCashLocalById: new Map<string, number>(),
        };
  // Last turn's funded clearing price per reachable commodity (clearingReferenceStage),
  // per lane (automatic asks) and measured shortage per book (shortageGrowthStage),
  // from one read.
  const clearingOn = (input.env.clearingReferenceStage ?? 0) >= 1;
  const shortageOn = (input.env.shortageGrowthStage ?? 0) >= 1;
  const freightDispatchOn = lookups.preset === "2027-default" && openingTurn === turn - 1;
  const lastOutcome = await producerMarketOutcomesCollection<{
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
        ...(freightDispatchOn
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
  );
  // The first turn with no stored posture anchors seeds them from the recent
  // clearing history (postureAnchorRules), one bounded read.
  if (lastOutcome && !lastOutcome.lanePostureAnchors) {
    const recent = await producerMarketOutcomesCollection<{
      _id: string;
      laneClearingPrices?: Record<string, number>;
    }>(db)
      .find(
        {
          _id: {
            $in: Array.from(
              { length: POSTURE_ANCHOR_SEED_TURNS },
              (_, i) => `${worldEpoch}:${openingTurn - i}`
            ),
          },
        },
        { projection: { laneClearingPrices: 1 } }
      )
      .toArray();
    lastOutcome.lanePostureAnchors = seedPostureAnchors(recent.map((o) => o.laneClearingPrices));
  }
  const lastClearing = clearingOn ? lastOutcome?.clearingPrices : undefined;
  const lastPressure = shortageOn ? lastOutcome?.bookPressure : undefined;
  const demandEnv = {
    ...input.env,
    producerOpeningTurn: openingTurn,
    producerOpeningTurnsBySector: entrantOpeningTurns,
    ...(lastClearing
      ? { lastClearingPriceByCommodity: new Map(Object.entries(lastClearing)) }
      : {}),
    ...(lastPressure ? { pressureByBook: new Map(Object.entries(lastPressure)) } : {}),
  };
  // The wider economy is sized once per world from a market baseline: the stored
  // one, or, on its first turn, the last few settled turns to build it from.
  let wideEconomyBaseline: WideEconomyBaseline | null = null;
  let wideEconomyBaselineTurns: WideEconomyMarketRow[][] | undefined;
  if ((input.env.wideEconomyStage ?? 0) >= 1) {
    const stored = await producerWideEconomyBaselineCollection<
      { _id: string } & WideEconomyBaseline
    >(db).findOne(
      { _id: worldEpoch },
      { projection: { units: 1, realGdp: 1, countryOfState: 1, weight: 1 } }
    );
    if (stored) {
      wideEconomyBaseline = {
        units: stored.units ?? {},
        realGdp: stored.realGdp ?? {},
        countryOfState: stored.countryOfState ?? {},
        ...(stored.weight ? { weight: stored.weight } : {}),
      };
    } else {
      const recent = await producerMarketOutcomesCollection<{
        _id: string;
        rows?: { commodity: string; supply: number; demand: number }[];
      }>(db)
        .find(
          {
            _id: {
              $in: Array.from(
                { length: WIDE_ECONOMY_BASELINE_TURNS },
                (_, i) => `${worldEpoch}:${openingTurn - i}`
              ),
            },
          },
          { projection: { rows: 1 } }
        )
        .toArray();
      // Stored rows are on the price phase's per-day basis; the buyer orders per turn.
      wideEconomyBaselineTurns = recent
        .map((doc) =>
          (doc.rows ?? []).map((r) => ({
            commodity: r.commodity,
            supply: r.supply / TURNS_PER_DAY,
            demand: r.demand / TURNS_PER_DAY,
          }))
        )
        .filter((rows) => rows.length > 0);
    }
  }
  // Recent real shortage per lane, newest first, for the seller's short-lane
  // boost; a turn without the record ends the run of turns.
  // Recent unsold share of new plant output per lane, the same way, for the
  // buyer's oversupplied-lane boost.
  let wideEconomyShortageHistory: Record<string, number>[] | undefined;
  let wideEconomySurplusHistory: Record<string, number>[] | undefined;
  if ((input.env.wideEconomyStage ?? 0) >= 1) {
    const ids = Array.from(
      { length: Math.max(WIDE_ECONOMY_SHORT_TURNS, WIDE_ECONOMY_SURPLUS_TURNS) },
      (_, i) => `${worldEpoch}:${openingTurn - i}`
    );
    const docs = await producerMarketOutcomesCollection<{
      _id: string;
      wideShortage?: Record<string, number>;
      wideSurplus?: Record<string, number>;
    }>(db)
      .find({ _id: { $in: ids } }, { projection: { wideShortage: 1, wideSurplus: 1 } })
      .toArray();
    const byId = new Map(docs.map((d) => [d._id, d]));
    const run = (pick: (d: (typeof docs)[number]) => Record<string, number> | undefined) => {
      const out: Record<string, number>[] = [];
      for (const id of ids) {
        const doc = byId.get(id);
        const value = doc ? pick(doc) : undefined;
        if (!value) break;
        out.push(value);
      }
      return out;
    };
    wideEconomyShortageHistory = run((d) => d.wideShortage).slice(0, WIDE_ECONOMY_SHORT_TURNS);
    wideEconomySurplusHistory = run((d) => d.wideSurplus).slice(0, WIDE_ECONOMY_SURPLUS_TURNS);
  }
  const demand = await buildProducerTurnDemand(db, {
    turn,
    worldEpoch,
    lookups,
    ...(wideEconomyShortageHistory ? { wideEconomyShortageHistory } : {}),
    ...(wideEconomySurplusHistory ? { wideEconomySurplusHistory } : {}),
    env: demandEnv,
    sectorOps: [],
    publicCarryIn,
    householdIncomeFloor: incomeFloor,
    openingShareByCountry,
    ...(baselineMacroIncomeByState ? { baselineMacroIncomeByState } : {}),
    ...(consumerFeaturesOn
      ? {
          equityPools,
          bondPools,
          priorEquityDividendsInByCurrency: householdSourceDoc?.floatDividendsBaselineByCurrency,
          priorBondCouponsInByCurrency: householdSourceDoc?.floatCouponsBaselineByCurrency,
          priorHouseholdBankDepositByState: householdSourceDoc?.householdBankDepositByState,
          centralBankExternalBroadMoneyByCountry,
        }
      : {}),
    ...(freightDispatchOn && lastOutcome?.books
      ? { freightGapsByCountry: fundedFreightGaps(lastOutcome.books) }
      : {}),
    // Read whatever pressure was recorded, whatever the shortage stages: the
    // oversupply cut must never treat a market whose buyers went short as a glut.
    ...(lastOutcome?.bookPressure ? { lastBookPressure: lastOutcome.bookPressure } : {}),
    carry: liveCarry(lookups, worldEpoch, openingTurn),
    publicAccountId: publicWallet,
    statePublicAccountId: statePublicWallet,
    investmentAccountId: investmentWallet,
    wideEconomyAccountId: wideEconomyWallet,
    wideEconomyBaseline,
    ...(wideEconomyBaselineTurns ? { wideEconomyBaselineTurns } : {}),
    ...(traders.length > 0
      ? {
          backgroundEconomies: traders.map((t) => ({
            countryId: t.countryId,
            accountId: t.accountId,
            byCommodity: t.byCommodity,
          })),
        }
      : {}),
  });
  for (const [commodity, scale] of demand.oversupplyScales ?? [])
    if (scale < 1)
      logger.info("producerMarket", "oversupply cut", {
        turn,
        commodity,
        scale: Math.round(scale * 1000) / 1000,
      });
  // A sector with no physical capacity yet settles as an explicit zero receipt
  // below. Any other preparation failure would leave a plant on legacy revenue
  // beside the funded market, so the turn fails instead.
  const idleSectorIds = demand.skippedSectors
    .filter((s) => s.reason === NO_PHYSICAL_CAPACITY)
    .map((s) => s.sectorId);
  const failed = demand.skippedSectors.filter((s) => s.reason !== NO_PHYSICAL_CAPACITY);
  if (failed.length > 0)
    throw new Error(
      `Funded producer turn could not prepare ${failed.length} sector(s): ${[...new Set(failed.map((f) => f.reason))].slice(0, 5).join("; ")}`
    );
  const publicScopes = demand.funding.map((f) => publicScope(f.countryId));
  const statePublicScopes = (demand.stateTransportFunding ?? []).map((s) =>
    statePublicScope(s.countryId, s.stateId)
  );
  const investmentScopes = demand.investmentFunding.map((f) => investmentScope(f.countryId));
  // First turn on: keep the baseline so the buyer never re-fits to later demand.
  if (demand.wideEconomyBaselineCreated)
    await producerWideEconomyBaselineCollection<{ _id: string }>(db).updateOne(
      { _id: worldEpoch },
      {
        $setOnInsert: {
          _id: worldEpoch,
          worldEpoch,
          turn,
          ...demand.wideEconomyBaselineCreated,
          createdAt: new Date(),
        },
      },
      { upsert: true }
    );
  // An older baseline gets its anchor-currency weights once, and keeps them.
  if (demand.wideEconomyBaselineWeights)
    await producerWideEconomyBaselineCollection<{ _id: string }>(db).updateOne(
      { _id: worldEpoch, weight: { $exists: false } },
      { $set: { weight: demand.wideEconomyBaselineWeights } }
    );
  const wideEconomyFunding = backgroundFundingByAccount(demand.wideEconomyOrders);
  // One wallet per country with a wider-economy buyer or seller line.
  const wideEconomyScopes = [
    ...new Set(
      [...demand.wideEconomyOrders, ...(demand.wideEconomyOffers ?? [])].map(
        (o) => o.countryId ?? ""
      )
    ),
  ].map(wideEconomyScope);
  // One collection account per importing or levying country; none when both are off.
  const levyByPlant = plantLevies(demand.planSector, lookups, turn);
  const tariffScopes = tariffCollectorScopes(
    demand.importTariffs,
    (c) => countryCurrency.get(c) ?? traders.find((t) => t.countryId === c)?.currency,
    levyByPlant
  );
  const tariffCollector = new Map(
    tariffScopes.map((s) => [s.countryId, producerWalletId(worldEpoch, s)])
  );
  const walletScopes = [
    ...demand.walletScopes,
    ...publicScopes,
    ...statePublicScopes,
    ...investmentScopes,
    ...wideEconomyScopes,
    ...traders.map((t) => t.scope),
    ...tariffScopes,
  ];
  const scopeById = new Map(walletScopes.map((s) => [producerWalletId(worldEpoch, s), s]));
  await createProducerWallets(db, worldEpoch, walletScopes);

  const apply = producerMoveApplier(db, turn);

  const publicFundingRows = demand.funding.map((f) => {
    const currency = countryCurrency.get(f.countryId)!;
    const rate = rateOf(currency);
    return {
      countryId: f.countryId,
      walletId: publicWallet(f.countryId),
      amountLocal: f.fundingLocal * rate,
      currencyCode: currency,
      localPerAnchor: rate,
    };
  });
  // Fiscal scale stage 2: the Treasury pays for public purchases from its real
  // cash, at most book primary spending times the country's scale, instead of
  // the outlay being minted. Unspent funding returns to it at close.
  const treasuryFunded =
    (input.env.fiscalScaleStage ?? 0) >= FISCAL_SCALE_STAGE.TAX_AND_SPEND
      ? await loadTreasuryFundingBudgets(db)
      : null;
  if (treasuryFunded)
    await apply(
      treasuryPublicFundingMoves(
        worldEpoch,
        turn,
        publicFundingRows.flatMap((row) => {
          const budget = treasuryFunded.get(row.countryId);
          if (!budget) return [];
          return [
            {
              ...row,
              budgetId: budget.budgetId,
              amountLocal: treasuryPublicFunding({
                requestedLocal: row.amountLocal,
                bookPrimarySpendingPerTurn: budget.bookPrimaryPerTurn,
                scale: budget.scale,
                treasuryCashLocal: budget.cashLocal,
              }),
            },
          ];
        })
      ),
      { tolerateRejected: true }
    );
  else
    await apply(
      batchProducerMoves(worldEpoch, turn, publicFundingMoves(worldEpoch, turn, publicFundingRows))
    );
  const { statePublicFunded, moves: statePublicMoves } = planStatePublicFundingMoves({
    worldEpoch,
    turn,
    stateTransportFunding: demand.stateTransportFunding,
    statePublicBudgets: demand.statePublicBudgets,
    claimedStatePublicFunding: demand.claimedStatePublicFunding,
    countryCurrency,
    rateOf,
    statePublicWallet,
  });
  if (statePublicMoves.length > 0)
    await apply(statePublicMoves, {
      tolerateRejected: true,
      statePublicBatchWorldEpoch: worldEpoch,
    });
  await apply(
    batchProducerMoves(
      worldEpoch,
      turn,
      investmentFundingMoves(
        worldEpoch,
        turn,
        demand.investmentFunding.map((f) => {
          const currency = countryCurrency.get(f.countryId)!;
          const rate = rateOf(currency);
          return {
            countryId: f.countryId,
            walletId: investmentWallet(f.countryId),
            amountLocal: f.fundingLocal * rate,
            currencyCode: currency,
            localPerAnchor: rate,
          };
        })
      )
    )
  );

  // Each background country's import budget (its orders' spend limits) and
  // the wider economy's budget, minted the same way and returned empty at
  // close. One batch: two batches of the same kind share one key, and the
  // second one replaced the first, so background countries lost their budget.
  const backgroundFunding = backgroundFundingByAccount(demand.backgroundOrders);
  await apply(
    batchProducerMoves(
      worldEpoch,
      turn,
      backgroundFundingMoves(worldEpoch, turn, [
        ...traders.flatMap((t) => {
          const anchor = backgroundFunding.get(t.accountId) ?? 0;
          if (!(anchor > 0)) return [];
          const rate = rateOf(t.currency);
          return [
            {
              countryId: t.countryId,
              walletId: t.accountId,
              amountLocal: anchor * rate,
              currencyCode: t.currency,
              localPerAnchor: rate,
            },
          ];
        }),
        ...wideEconomyScopes.flatMap((s) => {
          const walletId = wideEconomyWallet(s.countryId);
          const anchor = wideEconomyFunding.get(walletId) ?? 0;
          if (!(anchor > 0)) return [];
          const rate = rateOf(s.currency);
          return [
            {
              countryId: s.countryId,
              walletId,
              amountLocal: anchor * rate,
              currencyCode: s.currency,
              localPerAnchor: rate,
            },
          ];
        }),
      ])
    )
  );

  await apply(
    batchProducerMoves(
      worldEpoch,
      turn,
      householdTransferMoves(
        worldEpoch,
        turn,
        demand.householdTransfers.map((t) => {
          const scope = scopeById.get(t.walletId);
          const rate = rateOf(scope?.currency);
          return {
            walletId: t.walletId,
            amountLocal: t.amount * rate,
            currencyCode: scope!.currency,
            localPerAnchor: rate,
          };
        })
      )
    )
  );

  // Real closed-loop public-float capital income transfers: guarded debits
  // from equityMarketPools (stock float dividends) and bondMarketPools
  // (corporate + sovereign bond float coupons) credited directly to state
  // household wallets. Zero money creation.
  if (floatIncomeOn) {
    const planned = floatPoolToHouseholdMoves(
      worldEpoch,
      turn,
      (demand.floatPoolTransfers ?? []).map((t) => ({
        ...t,
        localPerAnchor: rateOf(t.currencyCode),
      }))
    );
    await apply(await recoverFloatPayoutMoves(db, worldEpoch, turn, planned));
  }

  // Growth income and the spending power top-up run alongside any opt-in consumer stages.
  const newIncomeMoves = newHouseholdIncomeMoves(
    worldEpoch,
    turn,
    (demand.newHouseholdIncome ?? []).map((t) => {
      const scope = scopeById.get(t.walletId);
      const rate = rateOf(scope?.currency);
      return {
        source: t.source,
        walletId: t.walletId,
        amountLocal: t.amount * rate,
        currencyCode: scope!.currency,
        localPerAnchor: rate,
      };
    })
  );
  for (const kind of [NEW_HOUSEHOLD_INCOME_KIND, HOUSEHOLD_SPENDING_POWER_KIND])
    await apply(
      batchProducerMoves(
        worldEpoch,
        turn,
        newIncomeMoves.filter((m) => m.kind === kind)
      )
    );

  // First live funded turn after spending power shipped: stamp the start of its ramp.
  // The guard keeps the first stamp; the shadow never writes.
  if (demand.householdSpendingPowerStartTurnToStamp != null)
    await gameConfigCollection(db).updateOne(
      { _id: "default", householdSpendingPowerStartTurn: { $exists: false } },
      { $set: { householdSpendingPowerStartTurn: demand.householdSpendingPowerStartTurnToStamp } }
    );

  if (input.seedHouseholds) {
    const wageBill = new Map<string, number>();
    for (const p of demand.preparedSectors)
      wageBill.set(
        p.plan.labourRecipientAccountId,
        (wageBill.get(p.plan.labourRecipientAccountId) ?? 0) + p.plan.labourCost
      );
    await apply(
      householdOpeningMoves(
        worldEpoch,
        HOUSEHOLD_OPENING_APPROVAL,
        [...wageBill].map(([walletId, perTurnAnchor]) => {
          const scope = scopeById.get(walletId);
          const rate = rateOf(scope?.currency);
          return {
            walletId,
            amountLocal: HOUSEHOLD_OPENING_TURNS * perTurnAnchor * rate,
            currencyCode: scope!.currency,
            localPerAnchor: rate,
          };
        })
      )
    );
  }

  // Real guarded household <-> bank deposit moves (`producerEconomyAccounts` <-> `centralBanks.externalBroadMoney`).
  // Higher rates move savings into banks for fractional-reserve lending; lower rates pull savings out to spend.
  if (bankDepositsOn) {
    demand.nextHouseholdBankDepositByState = await settleHouseholdBankMoves(db, {
      worldEpoch,
      turn,
      opening: householdSourceDoc?.householdBankDepositByState,
      stateForWallet: (walletId) => scopeById.get(walletId)?.stateId,
      apply,
      planned: await quoteFundedHouseholdBankMoves(
        db,
        worldEpoch,
        turn,
        (demand.householdBankTransfers ?? []).flatMap((bt) => {
          const rate = rateOf(bt.currencyCode);
          const centralBankId = getBankId(bt.countryId as CountryId);
          const centralBankCashLocal = centralBankCashLocalById.get(centralBankId);
          if (centralBankCashLocal === undefined) return [];
          return [
            {
              walletId: bt.walletId,
              stateId: bt.stateId,
              centralBankId,
              centralBankCashLocal,
              currencyCode: bt.currencyCode,
              localPerAnchor: rate,
              netDepositLocal: bt.netDepositAnchor * rate,
            },
          ];
        })
      ),
    });
  }

  const corpById = new Map(lookups.corporations.map((c) => [c._id.toHexString(), c]));
  const corpParty = (id: string): CloseParty => {
    const corp = corpById.get(id)!;
    const currency = corp.liquidCurrencyCode ?? "USD";
    return {
      collection: "corporations",
      filter: { _id: new ObjectId(id) },
      path: "liquidCapital",
      id,
      currencyCode: currency,
      localPerAnchor: rateOf(currency),
    };
  };
  const walletParty = (id: string): CloseParty => {
    const scope = scopeById.get(id);
    return {
      collection: PRODUCER_ACCOUNTS,
      filter: { _id: id },
      path: "cash",
      id,
      currencyCode: scope?.currency ?? "USD",
      localPerAnchor: rateOf(scope?.currency),
    };
  };

  const corpOfPlan = new Map(
    demand.preparedSectors.map((row) => [row.plan.id, row.plan.accountId])
  );
  const sectorOwner = new Map<string, string>();
  for (const corp of lookups.corporations)
    for (const sector of lookups.sectorsByCorp.get(corp._id.toString()) ?? [])
      sectorOwner.set(sector._id.toHexString(), corp._id.toHexString());
  // Closing transfers computed from the settled market and frozen with it: AI profit
  // and operating income to households, and the transition floor from unspent public
  // funding. One settlement write instead of thousands of money moves.
  const closeAtSettlement = (market: EconomyResult): SettlementClose => {
    const closingCash = new Map(market.accounts.map((a) => [a.id, a.cash]));
    // Tariffs and levies come off the buyers' cash first (producerTariffStage).
    const tariffs = collectionsAtClose({
      market,
      table: demand.importTariffs,
      levyByPlant,
      collectors: tariffCollector,
      closingCash,
    });
    const settledProfitByCorp = new Map<string, number>();
    const revenueBySector = new Map<string, number>();
    for (const r of market.producers) {
      const corp = corpOfPlan.get(r.id);
      if (corp) settledProfitByCorp.set(corp, (settledProfitByCorp.get(corp) ?? 0) + r.profit);
      const sectorId = demand.planSector.get(r.id);
      if (sectorId) revenueBySector.set(sectorId, r.revenue);
    }
    // A company's tariff on its imported inputs is a cost of the turn.
    for (const [id, paid] of tariffs?.paidByAccount ?? [])
      if (settledProfitByCorp.has(id))
        settledProfitByCorp.set(id, settledProfitByCorp.get(id)! - paid);
    const transfers: SettlementClose["transfers"] = planFundedClose({
      settledProfitByCorp,
      closingCash,
      ownerKindByCompany: demand.ownerKindByCompany,
      householdFor: (corpId) => demand.firstWalletByCorp.get(corpId)?.wallet ?? null,
      householdForPayee: demand.householdForPayee,
      corpParty,
      walletParty,
    }).map((t) => ({
      reason: t.reason,
      fromAccountId: t.from.id,
      toAccountId: t.to.id,
      amountAnchor: t.amountAnchor,
    }));
    if (tariffs) transfers.unshift(...tariffs.transfers);
    // Public funding kept for next turn on lines that stayed short. Set aside
    // before transition support and grants so the pool they draw on excludes it.
    const carryTargetByCountry: Record<string, LineCarry> = {};
    if (carryShare > 0) {
      // Settled outcomes name account, commodity, book, and optional public stateId.
      const outcomes = (market.orderOutcomes ?? []).map((o) => ({
        id: publicOrderId(o.accountId, o.commodity, o.book, o.stateId),
        requestedUnits: o.requestedUnits,
        deliveredUnits: o.deliveredUnits,
      }));
      for (const f of demand.funding) {
        const orders =
          demand.publicCarryOrders.find((o) => o.countryId === f.countryId)?.orders ?? [];
        const wanted = withHeldCarry(
          nextLineCarry(orders, outcomes, carryShare),
          demand.publicCarryHeld.get(f.countryId),
          new Map(orders.map((o) => [carryLineKey(o.commodity, o.book, o.stateId), o.fresh]))
        );
        const target = capCarry(wanted, closingCash.get(publicWallet(f.countryId)) ?? 0);
        if (carryTotal(target) > 0) carryTargetByCountry[f.countryId] = target;
      }
    }
    const carriedAside = (countryId: string) => carryTotal(carryTargetByCountry[countryId]);
    const support = input.firstFundedTurn
      ? transitionSupport({
          turn,
          firstFundedTurn: input.firstFundedTurn,
          sectors: lookups.corporations.flatMap((corp) =>
            (lookups.sectorsByCorp.get(corp._id.toString()) ?? []).map((sector) => ({
              sectorId: sector._id.toHexString(),
              countryId: String(sector.countryId ?? corp.countryId ?? ""),
              transition: sector.cutoverTransition,
              settledRevenue: revenueBySector.get(sector._id.toHexString()) ?? 0,
              mothballed: sector.mothballed === true,
              converted: sector.cutoverConvertedAtTurn != null,
            }))
          ),
          poolByCountry: new Map(
            demand.funding.map((f) => [
              f.countryId,
              Math.max(
                0,
                (closingCash.get(publicWallet(f.countryId)) ?? 0) - carriedAside(f.countryId)
              ),
            ])
          ),
        })
      : { payments: [], coverageByCountry: new Map<string, number>() };
    const byPayee = new Map<string, SettlementClose["transfers"][number]>();
    const paid: Record<string, number> = {};
    const bySector: Record<string, number> = {};
    const poolAfterSupport = new Map<string, number>();
    for (const f of demand.funding) {
      const pool = Math.max(
        0,
        (closingCash.get(publicWallet(f.countryId)) ?? 0) - carriedAside(f.countryId)
      );
      let spent = 0;
      for (const p of support.payments) if (p.countryId === f.countryId) spent += p.claim;
      poolAfterSupport.set(f.countryId, Math.max(0, pool - spent));
    }
    // Decommissioning grant for capacity retired this turn, from what transition
    // support left of the same unspent public funding, so the pool is never
    // claimed twice and nothing is paid from an empty one.
    const retiredBookBySector: Record<string, number> = {};
    const grantBySector: Record<string, number> = {};
    const grantByCountry = new Map<string, number>();
    const grantShare = input.env.decommissionGrantShare ?? DECOMMISSION_GRANT_DEFAULT_SHARE;
    if (
      grantShare > 0 &&
      idleRetireActive(input.env.idleRetireStage, turn, input.firstFundedTurn, inTransitionWindow)
    ) {
      const claims = lookups.corporations.flatMap((corp) =>
        (lookups.sectorsByCorp.get(corp._id.toString()) ?? []).flatMap((sector) => {
          const retiredBook =
            (sector.capacityBookAnchor ?? 0) *
            idleRetireSectorShare(
              sector,
              turn,
              input.firstFundedTurn != null
                ? input.firstFundedTurn + TRANSITION_WINDOW_TURNS
                : undefined
            );
          if (!(retiredBook > 0)) return [];
          retiredBookBySector[sector._id.toHexString()] = retiredBook;
          return [
            {
              sectorId: sector._id.toHexString(),
              countryId: String(sector.countryId ?? corp.countryId ?? ""),
              claim: retiredBook * Math.min(1, grantShare),
            },
          ];
        })
      );
      const grants = decommissionGrant({ claims, poolByCountry: poolAfterSupport });
      for (const g of grants.payments) {
        grantBySector[g.sectorId] = g.claim;
        grantByCountry.set(g.countryId, (grantByCountry.get(g.countryId) ?? 0) + g.claim);
        const owner = sectorOwner.get(g.sectorId)!;
        const from = publicWallet(g.countryId);
        const key = `decommission:${owner}:${from}`;
        const row = byPayee.get(key) ?? {
          reason: "decommission_grant",
          fromAccountId: from,
          toAccountId: owner,
          amountAnchor: 0,
        };
        row.amountAnchor += g.claim;
        byPayee.set(key, row);
      }
    }
    for (const p of support.payments) {
      paid[p.countryId] = (paid[p.countryId] ?? 0) + p.claim;
      bySector[p.sectorId] = (bySector[p.sectorId] ?? 0) + p.claim;
      const owner = sectorOwner.get(p.sectorId)!;
      const from = publicWallet(p.countryId);
      const key = `${owner}:${from}`;
      const row = byPayee.get(key) ?? {
        reason: "transition_support",
        fromAccountId: from,
        toAccountId: owner,
        amountAnchor: 0,
      };
      row.amountAnchor += p.claim;
      byPayee.set(key, row);
    }
    transfers.push(...byPayee.values());
    // What is still left of the public funding after carry, support and grants
    // goes to the same country's households instead of being burned.
    const spillByCountry: Record<string, number> = {};
    if (spillShare > 0) {
      const spill = procurementSpill({
        poolByCountry: new Map(
          [...poolAfterSupport].map(([c, pool]) => [
            c,
            Math.max(0, pool - (grantByCountry.get(c) ?? 0)),
          ])
        ),
        wallets: [...demand.householdWallets.values()].map((w) => ({
          accountId: w.accountId,
          countryId: w.countryId,
          wageBill: demand.wageBillByWallet.get(w.accountId) ?? 0,
        })),
        share: spillShare,
      });
      for (const p of spill) {
        spillByCountry[p.countryId] = (spillByCountry[p.countryId] ?? 0) + p.amountAnchor;
        transfers.push({
          reason: "procurement_spill",
          fromAccountId: publicWallet(p.countryId),
          toAccountId: p.accountId,
          amountAnchor: p.amountAnchor,
        });
      }
    }
    const deferredCorporateDistributions = transfers.filter(
      (transfer) => input.withholdCorporateTax === true && transfer.reason === "ai_dividend"
    );
    return {
      transfers: transfers.filter(
        (transfer) => input.withholdCorporateTax !== true || transfer.reason !== "ai_dividend"
      ),
      meta: {
        fundedHost: snapshotFundedHost(hostContext),
        deferredCorporateDistributions,
        paidByCountry: paid,
        supportBySector: bySector,
        retiredBookBySector,
        grantBySector,
        coverageByCountry: Object.fromEntries(support.coverageByCountry),
        publicCarryTarget: carryTargetByCountry,
        ...(spillShare > 0 ? { procurementSpillByCountry: spillByCountry } : {}),
        ...(tariffs
          ? {
              importTariffs: {
                ...tariffs.meta,
                paidByAccount: Object.fromEntries(tariffs.paidByAccount),
              },
            }
          : {}),
      },
    };
  };

  // State companies hold almost no cash of their own (profit is remitted, the
  // treasury backs losses), so on their own cash they would plan nothing and
  // leave their plants, workers and wages idle. The owning treasury advances
  // their full run before the market plans; what they do not spend goes back
  // right after settlement (see stateRunAdvanceRules).
  const stateCorpIds = new Set(
    [...demand.ownerKindByCompany].flatMap(([id, kind]) => (kind === "state" ? [id] : []))
  );
  const advanceCtx = {
    worldEpoch,
    turn,
    now: new Date(),
    rates,
    treasuryCurrency: (countryId: string) => countryCurrency.get(countryId),
  };
  const stateAdvances = await advanceStateRuns(db, advanceCtx, {
    plans: demand.preparedSectors.map((p) => p.plan),
    stateCorpIds,
  });
  const hostContext = {
    advanceCtx,
    apply,
    background,
    budgetIdByCountry,
    carryShare,
    closeAtSettlement,
    corpById,
    countryCurrency,
    db,
    demand,
    fundedReceiptOf,
    idleSectorIds,
    input,
    investmentWallet,
    lastOutcome,
    priorPostureAnchors: lastOutcome?.lanePostureAnchors ?? null,
    lookups,
    openingShareByCountry,
    hasBaselineMacroIncome: baselineMacroIncomeByState != null,
    openingTurn,
    publicWallet,
    statePublicWallet,
    statePublicFunded,
    rateOf,
    scopeById,
    shortageOn,
    stateAdvances,
    tariffCollector,
    tariffScopes,
    traders,
    treasuryFunded,
    turn,
    validRevenueShare,
    worldEpoch,
    walletScopes,
    rates,
  };
  return { kind: "context" as const, context: hostContext };
}
export type RunFundedProducerTurnStageContext = Extract<
  Awaited<ReturnType<typeof prepareRunFundedProducerTurn>>,
  { kind: "context" }
>["context"];

export async function runFundedProducerTurn(
  ...args: Parameters<typeof prepareRunFundedProducerTurn>
): Promise<FundedProducerTurnResult> {
  const resumed = await resumeFundedProducerTurn(...args);
  if (resumed) return resumed;
  const prepared = await prepareRunFundedProducerTurn(...args);
  return settleFundedProducerTurn(prepared.context);
}

/**
 * End-of-turn transfers from settled profit and closing balances: AI profit
 * (60%, capped by cash) to the households where the company employs, and each
 * operating payee's receipts to the households of its state. Player companies
 * keep their profit; state companies remit through the existing SOE sweep.
 */
export function planFundedClose(input: {
  settledProfitByCorp: ReadonlyMap<string, number>;
  /** Closing cash per account, anchor units. */
  closingCash: ReadonlyMap<string, number>;
  ownerKindByCompany: ReadonlyMap<string, ProfitOwnerKind>;
  householdFor: (corpId: string) => string | null;
  householdForPayee: ReadonlyMap<string, string>;
  corpParty: (id: string) => CloseParty;
  walletParty: (id: string) => CloseParty;
}): CloseTransfer[] {
  const transfers: CloseTransfer[] = [];
  const rows = [...input.settledProfitByCorp].flatMap(([accountId, profit]) => {
    const kind = input.ownerKindByCompany.get(accountId);
    if (!kind) return [];
    // State companies keep their profit here: the existing SOE sweep remits
    // to the treasury later in the turn, and remitting twice would drain them.
    const recipient = kind === "ai" ? input.householdFor(accountId) : null;
    return [
      {
        accountId,
        kind,
        profit,
        cash: input.closingCash.get(accountId) ?? 0,
        recipientAccountId: recipient,
      },
    ];
  });
  for (const t of distributeProfits(rows))
    transfers.push({
      reason: t.reason,
      amountAnchor: t.amount,
      from: input.corpParty(t.fromAccountId),
      to: input.walletParty(t.toAccountId),
    });
  for (const [payee, household] of input.householdForPayee) {
    const cash = input.closingCash.get(payee) ?? 0;
    if (payee !== household && cash > 0)
      transfers.push({
        reason: "operating_income",
        amountAnchor: cash,
        from: input.walletParty(payee),
        to: input.walletParty(household),
      });
  }
  return transfers;
}

/**
 * Live carry: physical stock and receipts live on the sector documents, cash in
 * the real accounts. Only the public-buyer basis is carried here: the opening
 * turn's settled plant value added per country, or on the first funded turn the
 * legacy realized revenue the sectors recorded.
 */
function liveCarry(
  lookups: CorporationLookups,
  worldEpoch: string,
  openingTurn: number
): ShadowCarryState {
  const valueAddedByCountry: Record<string, number> = {};
  for (const corp of lookups.corporations)
    for (const sector of lookups.sectorsByCorp.get(corp._id.toString()) ?? []) {
      const country = String(sector.countryId ?? corp.countryId ?? "");
      const r = sector.producerSettlement;
      let va: number;
      if (r && r.worldEpoch === worldEpoch && r.turn === openingTurn)
        va = r.revenue - r.inputsConsumed;
      else {
        const rate = lookups.exchangeRatesByCurrency.get(
          (resolveSectorHostCurrencyCode(sector, corp) ?? "USD") as CurrencyCode
        );
        va = rate && rate > 0 ? (sector.realizedRevenue ?? 0) / rate / TURNS_PER_DAY : 0;
      }
      if (Number.isFinite(va))
        valueAddedByCountry[country] = (valueAddedByCountry[country] ?? 0) + Math.max(0, va);
    }
  return {
    runId: `${worldEpoch}:live`,
    worldEpoch,
    turn: openingTurn,
    predecessorTurn: null,
    schemaVersion: 0,
    codeSha: null,
    accounts: {},
    plants: {},
    payables: [],
    references: {},
    valueAddedByCountry,
  };
}

/**
 * Corporations and sectors founded since the opening join the funded market
 * with empty producer books at the last settled turn. Anything carrying legacy
 * stock or arrears is left alone, so preparation still fails closed on it.
 */
async function admitNewProducerEntrants(
  db: Db,
  lookups: CorporationLookups,
  worldEpoch: string,
  turn: number
): Promise<void> {
  const corpOps: AnyBulkWriteOperation<Corporation>[] = [];
  const sectorOps: AnyBulkWriteOperation<CorporateSector>[] = [];
  for (const corp of lookups.corporations) {
    const sectors = lookups.sectorsByCorp.get(corp._id.toString()) ?? [];
    if (sectors.length === 0) continue;
    const books = newEntrantProducerBooks(corp, "corporation", worldEpoch, turn - 1);
    if (books)
      corpOps.push({
        updateOne: {
          filter: { _id: corp._id, producerPayables: { $exists: false } },
          update: { $set: books },
        },
      });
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
  }
  if (corpOps.length > 0) await corporationsCollection(db).bulkWrite(corpOps, { ordered: false });
  if (sectorOps.length > 0)
    await corporateSectorsCollection(db).bulkWrite(sectorOps, { ordered: false });
}

/** A configured sales-advance revenue share is used only inside (0, 1]. */
function validRevenueShare(share: number | undefined): share is number {
  return typeof share === "number" && Number.isFinite(share) && share > 0 && share <= 1;
}

class ProducerMoveDeliveryError extends Error {}

interface ProducerMoveOptions {
  tolerateRejected?: boolean;
  onApplied?: (move: MoneyMove) => void;
  statePublicBatchWorldEpoch?: string;
}

export function producerMoveApplier(db: Db, turn: number) {
  const apply = async (
    moves: ReturnType<typeof publicFundingMoves>,
    options: ProducerMoveOptions = {}
  ) => {
    const epoch = options.statePublicBatchWorldEpoch;
    const funding = moves[0]?.kind === "producer_state_public_funding";
    if (
      epoch &&
      moves.length > 1 &&
      db.client &&
      (!funding || moves.every((move) => move.record?.statePublicFunding)) &&
      (await assertTransactionSupportAtBoot())
    ) {
      const ordered = [...moves].sort(
        (a, b) =>
          (funding ? a.legs[0].collection! : a.legs[1].collection!).localeCompare(
            funding ? b.legs[0].collection! : b.legs[1].collection!
          ) || a.key.localeCompare(b.key)
      );
      const [batch] = batchProducerMoves(epoch, turn, ordered);
      const digest = createHash("sha256")
        .update(ordered.map((move) => move.key).join("\n"))
        .digest("hex")
        .slice(0, 16);
      const flow = funding ? "funding" : "return";
      try {
        await withSessionDb(db, (transactionDb) =>
          producerMoveApplier(
            transactionDb,
            turn
          )([
            {
              ...batch,
              key: `producer-state-public-${flow}:${epoch}:${turn}:batch:${digest}`,
              record: {
                ...batch.record,
                ...(funding
                  ? {
                      statePublicFundingBatch: ordered.map(
                        (move) => move.record!.statePublicFunding
                      ),
                    }
                  : {}),
              },
            },
          ])
        );
        return;
      } catch (error) {
        // Only a known rolled-back delivery can be split. Isolating a refusal
        // keeps the other states in batches and preserves their funding.
        if (!(error instanceof ProducerMoveDeliveryError)) throw error;
        if (funding && ordered.length > 4) {
          const midpoint = Math.floor(ordered.length / 2);
          await apply(ordered.slice(0, midpoint), options);
          await apply(ordered.slice(midpoint), options);
          return;
        }
      }
    }
    const entries: LedgerEntry[] = [];
    for (const move of moves) {
      let result = await applyMoneyMove(db, move);
      // An existing key may be a move a crash left half done: finish it.
      if (result.status === "replayed") result = await resumeMoneyMove(db, move.key);
      // A Treasury-funded move whose guarded debit found less cash than read
      // moved nothing; the public buyer goes without this turn.
      if (result.status === "rejected" && options.tolerateRejected) continue;
      // Reconcile a previously applied funding batch rather than minting it twice.
      if (result.status === "rejected") {
        const corrected = await reconcileAppliedFunding(db, move);
        if (corrected) continue;
        // The household opening seed lands once per world (its key carries the
        // world epoch). A retry after a later failure in the same turn rebuilds it
        // from that attempt's wage bill, so the amount can differ and the journal
        // refuses the repeat. The seed already landed: it is done, not a failure.
        if (await householdOpeningAlreadyApplied(db, move)) continue;
      }
      if (result.status !== "applied" && result.status !== "replayed")
        throw new ProducerMoveDeliveryError(
          `Producer money move ${move.key} ${result.status}${result.error ? `: ${result.error}` : ""}`
        );
      options.onApplied?.(move);
      // Witness the move in the ledger, like the settlement witnesses its own
      // cash; the id derives from the move key, so a replay adds nothing.
      const legs = producerMoveLedgerLegs(move);
      if (legs)
        entries.push({
          _id: new ObjectId(
            createHash("sha256").update(`${move.key}:ledger`).digest("hex").slice(0, 24)
          ),
          turn,
          createdAt: new Date(),
          txType: "producer_market_transfer",
          legs,
          balanced: Math.abs(legs.reduce((sum, leg) => sum + leg.anchorAmount, 0)) < 1e-6,
          emitSite: "producerMarket/fundedProducerTurn",
        });
    }
    if (entries.length > 0)
      await ledgerEntriesCollection(db)
        .insertMany(entries, { ordered: false })
        .catch((error: unknown) => {
          // Duplicate ids are replays already witnessed; anything else is real.
          const { code, writeErrors } = error as {
            code?: number;
            writeErrors?: { code?: number }[];
          };
          if (writeErrors ? writeErrors.some((e) => e.code !== 11000) : code !== 11000) throw error;
        });
  };
  return apply;
}
