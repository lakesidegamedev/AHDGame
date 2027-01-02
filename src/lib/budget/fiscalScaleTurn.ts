import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { representedCashDelta } from "@/lib/banking/rules/representedCashDelta";
import { checkBalancedTransfer } from "@/lib/banking/rules/invariants";
import { isDuplicateKeyError } from "@/lib/api/errors";
import {
  BankStageBatchGuardMiss,
  insertBankStageAliases,
  requireFreshBankStageKeys,
} from "@/lib/banking/npcBulkLoanService";
import { forgetSettlementTarget } from "@/lib/banking/settlementReadSnapshot";
/**
 * Turn shell for the dynamic fiscal scale (stage 1 and up). Reads this turn's
 * funded producer settlements grouped by country, converts them to local
 * currency, runs the rules and stores the result on each budget. Moves no
 * money. Two round trips: one grouped read, one bulk write. Stage 2 adds the
 * tax collection below.
 */
import { createHash } from "node:crypto";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { LedgerEntry } from "@/lib/ledger/types";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import type { MoneyMove, MoneyMoveRecordLeg, MoneyMoveStatus } from "@/lib/banking/moneyMove";
import { applyMoneyMove, resumeMoneyMove } from "@/lib/banking/moneyMove";
import {
  fiscalTaxMove,
  producerMoveLedgerLegs,
} from "@/lib/market/producerMarket/liveFundingRules";
import type { FederalBudget } from "@/lib/db/types/budget";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import {
  bookNonCorporateRevenuePerTurn,
  fiscalScaleLogLine,
  fiscalTaxCollection,
  medianFallbackFiscalScale,
  medianFiscalScale,
  nextFiscalScale,
  sumUniversalTaxReceiptsLocal,
  type FiscalScaleState,
} from "@/lib/budget/rules/fiscalScale";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import type { Document } from "mongodb";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import { producerHouseholdSourceCollection } from "@/lib/db/repositories/producerHouseholdSource";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { DemandScaleRampCountryState } from "@/lib/market/producerMarket/rules/demandScaleRamp";
import { logger } from "@/lib/observability/logger";

type ScaleBudget = Pick<
  FederalBudget,
  "_id" | "countryId" | "currencyCode" | "gdp" | "fiscalScale"
>;

/** This turn's funded value added per country, in anchor currency. */
export async function loadFundedOutputAnchorByCountry(
  db: Db,
  turn: number
): Promise<Map<string, number>> {
  const rows = await corporateSectorsCollection<Document>(db)
    .aggregate<{ _id: string; valueAdded: number }>([
      { $match: { "producerSettlement.turn": turn } },
      {
        $group: {
          _id: "$countryId",
          valueAdded: {
            $sum: {
              $max: [
                0,
                {
                  $subtract: [
                    { $ifNull: ["$producerSettlement.revenue", 0] },
                    { $ifNull: ["$producerSettlement.inputsConsumed", 0] },
                  ],
                },
              ],
            },
          },
        },
      },
    ])
    .toArray();
  const out = new Map<string, number>();
  for (const row of rows)
    if (row._id != null && Number.isFinite(row.valueAdded))
      out.set(String(row._id), row.valueAdded);
  return out;
}

export interface FiscalScaleMeasurement {
  states: Map<string, FiscalScaleState>;
  logLine: string;
}

/**
 * Measure and store every budget's scale for this turn. A budget whose
 * currency has no quote, or whose country settled nothing, carries its last
 * value; one that has never measured a scale borrows the median of the rest.
 * Returns the states by budget id so later stages read the same numbers.
 */
export async function measureFiscalScales(
  db: Db,
  input: {
    turn: number;
    stage: number;
    budgets: readonly ScaleBudget[];
    /** Local currency units per anchor unit. */
    rateByCurrency: ReadonlyMap<string, number>;
    /** World epoch + active M4 ramp: aligns fiscalScale floor with capacity-backed demandScale. */
    worldEpoch?: string;
    useDemandScaleRampFloor?: boolean;
  }
): Promise<FiscalScaleMeasurement> {
  const [outputAnchor, rampSource] = await Promise.all([
    loadFundedOutputAnchorByCountry(db, input.turn),
    input.useDemandScaleRampFloor && input.worldEpoch
      ? producerHouseholdSourceCollection<{
          _id: string;
          demandScaleRampByCountry?: Record<string, DemandScaleRampCountryState>;
        }>(db).findOne({ _id: input.worldEpoch }, { projection: { demandScaleRampByCountry: 1 } })
      : Promise.resolve(null),
  ]);
  const rampByCountry = rampSource?.demandScaleRampByCountry;
  const states = new Map<string, FiscalScaleState>();
  const logged: { countryId: string; state: FiscalScaleState }[] = [];
  const ops: AnyBulkWriteOperation<FederalBudget>[] = [];
  const measured: Array<{ budget: ScaleBudget; next: FiscalScaleState | null }> = [];
  for (const budget of input.budgets) {
    const countryId = String(budget.countryId ?? budget._id);
    const currency = resolveCountryCurrencyCode(budget) ?? "USD";
    const rate = input.rateByCurrency.get(currency);
    const anchor = outputAnchor.get(countryId);
    const settledLocal =
      anchor !== undefined && typeof rate === "number" && Number.isFinite(rate) && rate > 0
        ? anchor * rate
        : null;
    const rampScale = rampByCountry?.[countryId]?.demandScale;
    const bookGdpPerTurnLocal =
      typeof budget.gdp === "number" && Number.isFinite(budget.gdp) && budget.gdp > 0
        ? budget.gdp / TURNS_PER_YEAR
        : 0;
    const rampFloorLocal =
      typeof rampScale === "number" &&
      Number.isFinite(rampScale) &&
      rampScale > 0 &&
      bookGdpPerTurnLocal > 0
        ? rampScale * bookGdpPerTurnLocal
        : null;
    const fundedOutputLocal =
      settledLocal !== null && rampFloorLocal !== null
        ? Math.max(settledLocal, rampFloorLocal)
        : (settledLocal ?? rampFloorLocal);
    const prior = budget.fiscalScale ?? null;
    measured.push({
      budget,
      next: nextFiscalScale(prior, {
        turn: input.turn,
        fundedOutputLocal,
        bookGdpAnnualLocal: budget.gdp ?? 0,
      }),
    });
  }
  // A country with no funded output of its own borrows the median scale of
  // the countries that have one, so its debt service and placement still scale.
  const median = medianFiscalScale(measured.flatMap((row) => (row.next ? [row.next] : [])));
  for (const { budget, next: own } of measured) {
    const countryId = String(budget.countryId ?? budget._id);
    const prior = budget.fiscalScale ?? null;
    const next =
      own ??
      (median === null
        ? null
        : medianFallbackFiscalScale(prior, {
            turn: input.turn,
            median,
            bookGdpAnnualLocal: budget.gdp ?? 0,
          }));
    if (!next) continue;
    states.set(String(budget._id), next);
    logged.push({ countryId, state: next });
    if (prior && prior.turn === input.turn) continue;
    ops.push({
      updateOne: {
        // A re-run of the phase in the same turn finds the stamp and skips.
        filter: {
          _id: budget._id,
          $or: [
            { "fiscalScale.turn": { $exists: false } },
            { "fiscalScale.turn": { $lt: input.turn } },
          ],
        },
        update: { $set: { fiscalScale: next } },
      },
    });
  }
  if (ops.length > 0) await federalBudgetCollection(db).bulkWrite(ops, { ordered: false });
  const logLine = fiscalScaleLogLine(input.turn, input.stage, logged);
  logger.info("fiscalScale", "Measured fiscal scales", {
    turn: input.turn,
    stage: input.stage,
    summary: logLine,
  });
  return { states, logLine };
}

interface TaxBudget {
  _id: unknown;
  countryId?: string;
  currencyCode?: string;
  revenue?: {
    total?: number;
    domesticCorporateTax?: number;
    foreignCorporateTax?: number;
    automationLevy?: number;
  };
  universalTaxReceiptsLocal?: FederalBudget["universalTaxReceiptsLocal"];
  bankLevyCharterReceiptsLocal?: FederalBudget["bankLevyCharterReceiptsLocal"];
  automationLevyReceiptsLocal?: number;
  treasuryCashLocal?: number;
}

/**
 * Fiscal scale stage 2: collect each country's real taxes from its household
 * wallets into Treasury cash, one journaled move per country, witnessed in the
 * ledger. Returns the cash collected by budget id so the caller's coupon bound
 * sees it. A move that finds a wallet short of what was read moves nothing.
 */
export async function collectFiscalTaxes(
  db: Db,
  input: {
    turn: number;
    worldEpoch: string | undefined;
    budgets: readonly TaxBudget[];
    scaleByBudget: ReadonlyMap<string, number>;
    rateByCurrency: ReadonlyMap<string, number>;
    resetTreasuryTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>;
    fundedTariffsLocalByCountry?: ReadonlyMap<string, number>;
    playerTaxesLocalByCountry?: ReadonlyMap<string, number>;
  }
): Promise<Map<string, number>> {
  const collected = new Map<string, number>();
  const worldEpoch = input.worldEpoch;
  if (!worldEpoch) return collected;
  const walletsRead = producerEconomyAccountsCollection<{
    _id: string;
    countryId: string;
    cash: number;
    currency: string;
  }>(db)
    .find(
      { kind: "households", worldEpoch },
      { projection: { countryId: 1, cash: 1, currency: 1 } }
    )
    .toArray();
  const priorMovesRead = bankMoneyMovesCollection<{
    _id: string;
    kind: string;
    turn: number;
    status: MoneyMoveStatus;
    legs: MoneyMoveRecordLeg[];
  }>(db)
    .find(
      {
        _id: {
          $in: input.budgets.map(
            (b) => `fiscal-scale-tax:${worldEpoch}:${input.turn}:${String(b.countryId ?? b._id)}`
          ),
        },
        kind: "fiscal_scale_tax",
        turn: input.turn,
      },
      { projection: { kind: 1, turn: 1, status: 1, legs: 1 } }
    )
    .toArray();
  const [wallets, priorMoves] = await Promise.all([walletsRead, priorMovesRead]);
  const walletsByCountry = new Map<string, typeof wallets>();
  for (const w of wallets) {
    const list = walletsByCountry.get(w.countryId) ?? [];
    list.push(w);
    walletsByCountry.set(w.countryId, list);
  }
  const priorById = new Map(priorMoves.map((move) => [move._id, move]));
  const entries: LedgerEntry[] = [];
  const summary: string[] = [];
  const plans = input.budgets.flatMap((budget) => {
    const budgetId = String(budget._id);
    const countryId = String(budget.countryId ?? budget._id);
    const currency = resolveCountryCurrencyCode(budget) ?? "USD";
    const rate = input.rateByCurrency.get(currency);
    const key = `fiscal-scale-tax:${worldEpoch}:${input.turn}:${countryId}`;
    const prior = priorById.get(key);
    if (!prior && !(typeof rate === "number" && Number.isFinite(rate) && rate > 0)) return [];
    const tax = fiscalTaxCollection({
      bookRevenuePerTurn: bookNonCorporateRevenuePerTurn(budget.revenue, {
        corporateUniversalTaxesLocal: sumUniversalTaxReceiptsLocal(
          budget.universalTaxReceiptsLocal
        ),
        bankLevyCharterLocal: budget.bankLevyCharterReceiptsLocal?.receiptsLocal,
        automationLevyLocal: budget.automationLevyReceiptsLocal,
        fundedTariffsLocal: input.fundedTariffsLocalByCountry?.get(countryId),
        playerIncomeAndCapitalGainsLocal: input.playerTaxesLocalByCountry?.get(countryId),
      }),
      scale: input.scaleByBudget.get(budgetId),
      payers: (walletsByCountry.get(countryId) ?? [])
        .filter((w) => w.currency === currency)
        .map((w) => ({ id: w._id, cash: w.cash })),
    });
    const resetTarget = input.resetTreasuryTargets?.get(countryId);
    const move: MoneyMove | null = prior
      ? { key, kind: prior.kind, turn: prior.turn, legs: prior.legs }
      : fiscalTaxMove({
          worldEpoch,
          turn: input.turn,
          countryId,
          budgetId,
          currencyCode: currency,
          localPerAnchor: rate!,
          byPayer: tax.byPayer,
          resetTarget,
        });
    return move ? [{ budgetId, countryId, currency, prior, tax, move, resetTarget }] : [];
  });
  const fresh = plans.filter(({ prior }) => !prior);
  const batchApplied = await settleFiscalTaxBatch(db, input.turn, fresh);
  const batched = new Set(batchApplied ? fresh.map(({ move }) => move.key) : []);
  await Promise.all(
    plans.map(async ({ budgetId, countryId, prior, tax, move, resetTarget }) => {
      if (!batched.has(move.key)) {
        let result = prior ? await resumeMoneyMove(db, move.key) : await applyMoneyMove(db, move);
        if (!prior && result.status === "replayed") result = await resumeMoneyMove(db, move.key);
        if (result.status !== "applied" && result.status !== "replayed") {
          logger.warn("fiscalScale", "Tax money move failed", {
            key: move.key,
            status: result.status,
            error: result.error,
          });
          return;
        }
      }
      const settledLocal = move.legs
        .filter(
          (leg) =>
            leg.kind === "credit" &&
            ((leg.collection === "federalBudget" &&
              String(leg.filter?._id) === budgetId &&
              leg.path === "treasuryCashLocal") ||
              (resetTarget !== undefined &&
                leg.collection === resetTarget.collection &&
                String(leg.filter?._id) === resetTarget.filter._id &&
                leg.path === resetTarget.path))
        )
        .reduce((sum, leg) => sum + leg.amount, 0);
      if (!Number.isFinite(settledLocal) || settledLocal < 0)
        throw new Error("Invalid fiscal tax receipt amount");
      collected.set(budgetId, settledLocal);
      summary.push(
        `${countryId}=${settledLocal.toExponential(2)}${prior ? " (recorded)" : `/${tax.dueLocal.toExponential(2)}`}`
      );
      if (!batched.has(move.key)) {
        const entry = fiscalTaxLedgerEntry(move, input.turn);
        if (entry) entries.push(entry);
      }
    })
  );
  if (entries.length > 0)
    await ledgerEntriesCollection(db).bulkWrite(
      entries.map((entry) => ({
        updateOne: {
          filter: { _id: entry._id },
          update: { $setOnInsert: entry },
          upsert: true,
        },
      })),
      { ordered: false }
    );
  logger.info("fiscalScale", "Taxes collected/due", { turn: input.turn, summary: summary.sort() });
  return collected;
}

function fiscalTaxLedgerEntry(move: MoneyMove, turn: number): LedgerEntry | undefined {
  const legs = producerMoveLedgerLegs(move);
  if (!legs) return;
  return {
    _id: new ObjectId(createHash("sha256").update(`${move.key}:ledger`).digest("hex").slice(0, 24)),
    turn,
    createdAt: new Date(),
    txType: "producer_market_transfer",
    legs,
    balanced: Math.abs(legs.reduce((sum, leg) => sum + leg.anchorAmount, 0)) < 1e-6,
    emitSite: "budget/fiscalScaleTurn",
  };
}

async function settleFiscalTaxBatch(
  db: Db,
  turn: number,
  plans: { currency: string; move: MoneyMove }[]
): Promise<boolean> {
  if (!plans.length || boundSession(db) || typeof db.client?.startSession !== "function")
    return false;
  const members = plans.map(({ currency, move }) => ({
    ...move,
    turn,
    currency,
    projections: [],
    event: { kind: "monetary.executed" as const, command: "turn.fiscalScale.collectTaxes" },
  }));
  if (members.some(({ legs }) => checkBalancedTransfer(legs).length)) return false;
  const entries = members.map((move) => fiscalTaxLedgerEntry(move, turn));
  if (entries.some((entry) => !entry?.balanced)) return false;
  const now = new Date();
  const writes = members.flatMap(({ legs }) =>
    legs.map((leg) => {
      const delta = leg.kind === "debit" ? -leg.amount : leg.amount;
      return {
        leg,
        operation: {
          updateOne: {
            filter: {
              ...leg.filter,
              ...representedCashDelta(leg.path!, delta),
              pendingMoneyMoveReceipt: { $exists: false },
            },
            update: {
              $inc: { [leg.path!]: delta, moneyMoveRevision: 1 },
              $set: { updatedAt: now },
            },
          },
        },
      };
    })
  );
  const wallets = writes
    .filter(({ leg }) => leg.kind === "debit")
    .map(({ operation }) => operation);
  const budgetCredits = writes
    .filter(({ leg }) => leg.kind === "credit" && leg.collection === "federalBudget")
    .map(({ operation }) => operation);
  const resetCredits = writes
    .filter(({ leg }) => leg.kind === "credit" && leg.collection === "resetNationalTreasuries")
    .map(({ operation }) => operation);
  try {
    await withSessionDb(db, async (tx) => {
      await requireFreshBankStageKeys(
        tx,
        members.map(({ key }) => key)
      );
      const debited = await producerEconomyAccountsCollection(tx).bulkWrite(wallets);
      if (debited.matchedCount !== wallets.length) throw new BankStageBatchGuardMiss();
      if (budgetCredits.length) {
        const credited = await federalBudgetCollection(tx).bulkWrite(budgetCredits);
        if (credited.matchedCount !== budgetCredits.length) throw new BankStageBatchGuardMiss();
      }
      if (resetCredits.length) {
        const credited = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(
          tx
        ).bulkWrite(resetCredits as AnyBulkWriteOperation<ResetNationalTreasurySnapshot>[]);
        if (credited.matchedCount !== resetCredits.length) throw new BankStageBatchGuardMiss();
      }
      await insertBankStageAliases(tx, `fiscal-scale-tax-wave:${turn}`, members);
      await ledgerEntriesCollection(tx).insertMany(entries.filter((entry) => entry !== undefined));
    });
  } catch (error) {
    if (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) return false;
    throw error;
  }
  for (const { leg } of writes)
    forgetSettlementTarget(db, "cash", leg.collection!, String(leg.filter?._id));
  return true;
}
