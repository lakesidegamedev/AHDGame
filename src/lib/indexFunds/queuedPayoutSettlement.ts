/** Queued redemptions freeze cash, units and receipts before either balance changes. */
import { createHash } from "node:crypto";
import { ObjectId, type Db, type Document, type Filter } from "mongodb";
import type { IndexFund, IndexFundRedemptionQueueEntry } from "@/lib/db/types/indexFund";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { buildPersonalBalanceInc } from "@/lib/currency/characterFunds";
import { buildTxDocs, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { finalizeLedgerEntry } from "@/lib/ledger/emit";
import { resolveLedgerTurn } from "@/lib/ledger/ledgerTurn";
import { deriveLedgerEntries } from "@/lib/ledger/deriveFromTx";
import { MONEY_MOVE_COLLECTION } from "@/lib/banking/moneyMove";
import { resumeSettlement, settleTransition } from "@/lib/banking/settlementJournal";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import { prepareAuditRecord } from "@/lib/audit/recordAudit";
import { redemptionEntryStatusAfterPayout } from "./fundRedemptionQueue";
import { recoverPayoutBatches, type PayoutBatchMarker } from "./queuedPayoutBatch";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { indexFundRedemptionQueueCollection } from "@/lib/db/repositories/indexFundRedemptionQueue";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

const QUEUE = "indexFundRedemptionQueue";
type PayoutJournalRecord = {
  _id: string;
  status: string;
  legs: { applied: boolean; refusal?: string }[];
};

/**
 * The balance one queued payout credits, and its path. NPP investment cash is
 * ₳-denominated; a character's wallet is native, so the anchor amount is
 * multiplied by the fund's rate before it lands (the A0 defect that mispriced
 * every non-USD fund).
 */
export interface HolderCreditTarget {
  collection: string;
  path: string;
}

/** The balance document a queued payout credits. */
export function queuedRedemptionHolderKey(
  entry: Pick<IndexFundRedemptionQueueEntry, "characterId" | "imperialCharacterId" | "nppId">
): string {
  if (entry.characterId) return `characters:${entry.characterId}`;
  if (entry.imperialCharacterId) return `imperialCharacters:${entry.imperialCharacterId}`;
  return `npps:${entry.nppId}`;
}

export function holderCreditTarget(
  fund: IndexFund,
  entry: Pick<IndexFundRedemptionQueueEntry, "characterId" | "imperialCharacterId" | "nppId">,
  credit: number,
  forexEnabled: boolean
): HolderCreditTarget | null {
  if (entry.characterId)
    return {
      collection: "characters",
      path: Object.keys(buildPersonalBalanceInc(credit, fund.anchorCurrencyCode, forexEnabled))[0],
    };
  if (entry.imperialCharacterId)
    return {
      collection: "imperialCharacters",
      path: Object.keys(buildPersonalBalanceInc(credit, fund.anchorCurrencyCode, forexEnabled))[0],
    };
  if (entry.nppId) return { collection: "npps", path: "nppInvestmentCashAnchor" };
  return null;
}

export type ClaimedRedemption = IndexFundRedemptionQueueEntry & {
  settlementClaimId?: string;
  processingTurn?: number;
  payoutPlan?: BankingTransition & { legacyUnitsBurned?: number };
  /** Set while this claim is a member of a batched payout; see queuedPayoutBatch.ts. */
  payoutBatch?: PayoutBatchMarker;
};
export async function loadQueuedPayoutAuditContext(
  db: Db,
  preloaded?: { thresholds: Awaited<ReturnType<typeof loadTxThresholds>>; turnLength: number }
) {
  const [thresholds, turnLength, config, ledgerTurn] = await Promise.all([
    preloaded?.thresholds ?? loadTxThresholds(db),
    preloaded?.turnLength ?? loadTurnLengthMinutes(db),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { ledgerShadow: 1, auditLog: 1 } }
    ),
    resolveLedgerTurn(db),
  ]);
  return {
    thresholds,
    turnLength,
    shadow: config?.ledgerShadow === true,
    auditEnabled: config?.auditLog !== false,
    /** The turn whose closing snapshot holds cash settled under this context (#3022). */
    ledgerTurn,
  };
}
type AuditContext = Awaited<ReturnType<typeof loadQueuedPayoutAuditContext>>;
export type QueuedPayoutAuditContext = AuditContext;
function receiptId(key: string, kind: string) {
  return new ObjectId(createHash("sha256").update(`${key}:${kind}`).digest("hex").slice(0, 24));
}
/** Every receipt id one payout can publish under `receiptKey`, as strings. */
export function payoutReceiptIds(receiptKey: string): string[] {
  return ["fund", "audit", ...Array.from({ length: 8 }, (_, i) => `ledger:${i}`)].map((kind) =>
    String(receiptId(receiptKey, kind))
  );
}
async function finish(db: Db, plan: BankingTransition) {
  const result = await settleTransition(db, plan);
  return result.status === "replayed" && result.error ? resumeSettlement(db, plan.key) : result;
}

/** Only a recorded credit refusal permits compensation; an unknown acknowledgement never does. */
async function refundRefusedPayout(db: Db, entry: ClaimedRedemption): Promise<boolean> {
  const plan = entry.payoutPlan!;
  const record = await bankMoneyMovesCollection<PayoutJournalRecord>(db).findOne({ _id: plan.key });
  if (!record?.legs?.[0]?.applied || !record?.legs?.[1]?.refusal) return false;
  const amount = plan.legs[0].amount;
  const units = entry.payoutPlan?.legacyUnitsBurned ?? 0;
  const refund: BankingTransition = {
    key: `${plan.key}:refund`,
    kind: "fund_redemption_refund",
    turn: plan.turn,
    currency: plan.currency,
    legs: [
      {
        kind: "credit",
        amount,
        collection: "indexFunds",
        filter: { _id: entry.fundId },
        path: "cashAnchor",
        note: "Return the refused payout's original debit",
      },
      { kind: "mint", amount, note: "Contra for reversal of the original undelivered debit" },
    ],
    projections: [
      ...(units > 0
        ? [
            {
              collection: "indexFunds",
              filter: { _id: entry.fundId },
              update: { $inc: { unitSupply: units } },
              note: "Restore legacy units burned with the refused debit",
            },
          ]
        : []),
      {
        collection: MONEY_MOVE_COLLECTION,
        filter: { _id: plan.key, "legs.0.applied": true, "legs.1.refusal": { $exists: true } },
        update: {
          $set: {
            status: "rejected",
            error: "Refused payout compensated",
            compensationKey: `${plan.key}:refund`,
          },
        },
        note: "Close the original refusal only after cash and legacy units are restored",
      },
      {
        collection: QUEUE,
        filter: { _id: entry._id, settlementClaimId: entry.settlementClaimId },
        update: {
          $set: {
            status: entry.paidAmountAnchor > 0 ? "partial" : "queued",
            updatedAt: new Date(),
          },
          $unset: {
            processingStartedAt: "",
            processingTurn: "",
          },
        },
        note: "Release this compensated claim without changing the unpaid obligation",
      },
    ],
    event: { kind: "prop.traded", command: "fund_redemption_refund" },
  };
  const result = await finish(db, refund);
  if (result.error || !["applied", "replayed"].includes(result.status)) return false;
  return true;
}

async function rejectedWithoutCash(db: Db, key: string) {
  const record = await bankMoneyMovesCollection<PayoutJournalRecord>(db).findOne(
    { _id: key },
    { projection: { status: 1, legs: 1 } }
  );
  return (
    record?.status === "rejected" && record.legs.every((leg: { applied: boolean }) => !leg.applied)
  );
}

/** Old marker-less processing rows remain untouched; their cash outcome cannot be inferred. */
const recoveryFilter: Filter<ClaimedRedemption> = {
  settlementClaimId: { $exists: true },
  $or: [{ status: "processing" }, { pendingSettlementProjection: { $exists: true } }],
};
export async function recoverQueuedPayouts(db: Db, fundId: ObjectId, turn: number) {
  const entries = await indexFundRedemptionQueueCollection<ClaimedRedemption>(db)
    .find({ fundId, ...recoveryFilter })
    .toArray();
  return recoverPayoutEntries(db, entries, turn);
}
/** The ordinary cron recovers every frozen payout before pricing any fund. */
export async function recoverAllQueuedPayouts(db: Db, turn: number) {
  const entries = await indexFundRedemptionQueueCollection<ClaimedRedemption>(db)
    .find(recoveryFilter)
    .toArray();
  return recoverPayoutEntries(db, entries, turn);
}
async function recoverPayoutEntries(db: Db, entries: ClaimedRedemption[], turn: number) {
  const batched = await recoverPayoutBatches(
    db,
    entries.flatMap((entry) =>
      entry.payoutBatch ? [{ ...entry, payoutBatch: entry.payoutBatch }] : []
    ),
    turn
  );
  let changed = batched.changed,
    recovered = batched.recovered;
  for (const entry of entries) {
    if (entry.payoutBatch) continue;
    if (entry.payoutPlan) {
      const result = await finish(db, entry.payoutPlan);
      if (!result.error && ["applied", "replayed"].includes(result.status)) {
        changed = true;
        if (result.newlyAppliedProjections.includes(entry.payoutPlan.projections.length - 1))
          recovered++;
      } else if (await refundRefusedPayout(db, entry)) changed = true;
      else if (
        result.status === "rejected" &&
        (await rejectedWithoutCash(db, entry.payoutPlan.key))
      ) {
        await indexFundRedemptionQueueCollection<Document>(db).updateOne(
          { _id: entry._id, settlementClaimId: entry.settlementClaimId },
          {
            $set: { status: entry.paidAmountAnchor > 0 ? "partial" : "queued" },
            $unset: {
              settlementClaimId: "",
              payoutPlan: "",
              processingStartedAt: "",
              processingTurn: "",
            },
          }
        );
        changed = true;
      } else throw new Error(result.error ?? "Queued payout requires reconciliation");
      continue;
    }
    // No financial write can start until this exact claim freezes its plan.
    // Clearing the token fences a suspended worker from publishing a late plan.
    if (entry.processingTurn !== undefined && entry.processingTurn < turn) {
      const released = await indexFundRedemptionQueueCollection<Document>(db).updateOne(
        {
          _id: entry._id,
          status: "processing",
          settlementClaimId: entry.settlementClaimId,
          payoutPlan: { $exists: false },
          processingTurn: entry.processingTurn,
        },
        {
          $set: { status: entry.paidAmountAnchor > 0 ? "partial" : "queued" },
          $unset: { settlementClaimId: "", processingStartedAt: "", processingTurn: "" },
        }
      );
      changed ||= released.matchedCount > 0;
    }
  }
  return { changed, recovered };
}

/**
 * The receipts one queued payout publishes: the fund transaction, the cash
 * witness, its shadow ledger rows and the action audit. Ids derive from
 * `receiptKey`, so a replay of the same payout inserts nothing twice.
 */
export function payoutReceiptDocs(input: {
  fund: IndexFund;
  entry: ClaimedRedemption;
  receiptKey: string;
  settlementKey: string;
  holderId: ObjectId;
  holder: Document;
  credit: number;
  paidAmount: number;
  units: number;
  remainingUnits: number;
  nav: number;
  turn: number;
  audit: AuditContext;
  nppCurrency: CurrencyCode;
  now: Date;
}) {
  const { fund, entry, receiptKey, holderId, holder, credit, paidAmount, units, nav, turn, audit } =
    input;
  const npp = !entry.characterId && !entry.imperialCharacterId;
  const txId = receiptId(receiptKey, "fund");
  const tx: TxInput = {
    type: "index_fund_redeem",
    turn,
    createdAt: input.now,
    subjectType: npp ? "npp" : "character",
    subjectId: holderId,
    subjectName: npp ? `NPP ${holderId}` : String(holder.name ?? "Fund holder"),
    amount: credit,
    anchorAmount: paidAmount,
    currencyCode: npp ? input.nppCurrency : fund.anchorCurrencyCode,
    counterpartyType: "system",
    counterpartyName: fund.name,
    meta: {
      fundId: String(fund._id),
      fundName: fund.name,
      fundSlug: fund.slug,
      fundTicker: fund.tickerSymbol,
      fundCurrency: fund.anchorCurrencyCode,
      units,
      navAnchor: nav,
      source: "cron_queue",
      queuedRemainder: input.remainingUnits,
      settlementKey: input.settlementKey,
      ...(entry.imperialCharacterId ? { imperial: true } : {}),
    },
  };
  const [financial] = buildTxDocs([tx], audit.thresholds, audit.turnLength, new Map());
  financial._id = txId;
  return {
    fund: {
      _id: txId,
      fundId: fund._id,
      kind: "redemption",
      holderKind: entry.holderKind,
      ...(entry.characterId ? { characterId: entry.characterId } : {}),
      ...(entry.imperialCharacterId ? { imperialCharacterId: entry.imperialCharacterId } : {}),
      ...(entry.nppId ? { nppId: entry.nppId } : {}),
      units,
      navAnchor: nav,
      amountAnchor: paidAmount,
      note: "Paid from queued redemption",
      createdAt: input.now,
    } as Record<string, unknown>,
    financial: { ...financial } as Record<string, unknown>,
    ledger: (audit.shadow ? deriveLedgerEntries([financial]) : []).map(
      (row, index) =>
        ({
          ...finalizeLedgerEntry({ ...row, turn: audit.ledgerTurn ?? row.turn }),
          _id: receiptId(receiptKey, `ledger:${index}`),
        }) as Record<string, unknown>
    ),
    audit: audit.auditEnabled
      ? ({
          ...prepareAuditRecord(
            {
              source: "system",
              action: "fund.sell",
              category: "money",
              subject: { type: npp ? "npp" : "character", id: holderId, name: tx.subjectName },
              amount: credit,
              anchorAmount: paidAmount,
              currencyCode: tx.currencyCode,
              meta: tx.meta,
              refs: { financialTxLogId: txId },
              outcome: "ok",
            },
            { turn, ts: input.now, turnLengthMinutes: audit.turnLength }
          ),
          _id: receiptId(receiptKey, "audit"),
        } as Record<string, unknown>)
      : undefined,
  };
}

export async function settleQueuedPayout(
  db: Db,
  input: {
    fund: IndexFund;
    entry: ClaimedRedemption;
    claimId: string;
    paidAmount: number;
    paidNative: number;
    units: number;
    remainingUnits: number;
    nav: number;
    turn: number;
    forexEnabled: boolean;
    nppCurrency: CurrencyCode;
    audit: AuditContext;
    holder: Document | undefined;
  }
): Promise<boolean> {
  const { fund, entry, claimId, paidAmount, paidNative, units, remainingUnits, nav, turn, audit } =
    input;
  const holderId = entry.characterId ?? entry.imperialCharacterId ?? entry.nppId;
  if (!holderId) return false;
  const holder = input.holder;
  if (!holder) return false;
  const credit = entry.characterId || entry.imperialCharacterId ? paidNative : paidAmount;
  const target = holderCreditTarget(fund, entry, credit, input.forexEnabled);
  if (!target) return false;
  const { collection, path } = target;
  const now = new Date(),
    key = `fund-redemption:${entry._id}:${claimId}`;
  const receipts = payoutReceiptDocs({
    fund,
    entry,
    receiptKey: key,
    settlementKey: key,
    holderId,
    holder,
    credit,
    paidAmount,
    units,
    remainingUnits,
    nav,
    turn,
    audit,
    nppCurrency: input.nppCurrency,
    now,
  });
  const burnUnits = entry.unitsBurnedAtRequest !== true;
  const plan: BankingTransition & { legacyUnitsBurned: number } = {
    key,
    kind: "fund_queued_redemption",
    turn,
    currency: fund.anchorCurrencyCode,
    legacyUnitsBurned: burnUnits ? units : 0,
    legs: [
      {
        kind: "debit",
        amount: paidAmount,
        collection: "indexFunds",
        path: "cashAnchor",
        filter: { _id: fund._id, ...(burnUnits ? { unitSupply: fund.unitSupply } : {}) },
        ...(burnUnits ? { set: { unitSupply: fund.unitSupply - units } } : {}),
        note: "Queued payout and legacy unit burn",
      },
      {
        kind: "credit",
        amount: credit,
        collection,
        path,
        filter: { _id: holderId },
        note: "Original quoted holder payout",
      },
      // The existing FX conversion is frozen, not repriced on recovery.
      ...(credit !== paidAmount
        ? [
            {
              kind: "burn" as const,
              amount: paidAmount,
              note: "Anchor side of the frozen fund-to-wallet conversion",
            },
            {
              kind: "mint" as const,
              amount: credit,
              note: "Native side of the same frozen conversion",
            },
          ]
        : []),
    ],
    projections: [
      {
        collection: "indexFundTransactions",
        insert: receipts.fund,
        note: "Original fund payout receipt",
      },
      {
        collection: "financialTxLog",
        insert: receipts.financial,
        note: "Original native and anchor cash witness",
      },
      ...receipts.ledger.map((row) => ({
        collection: "ledgerEntries",
        insert: row,
        note: "Original payout ledger witness",
      })),
      ...(receipts.audit
        ? [
            {
              collection: "actionAuditLog",
              insert: receipts.audit,
              note: "Original queued payout action audit",
            },
          ]
        : []),
      {
        collection: QUEUE,
        filter: { _id: entry._id, status: "processing", settlementClaimId: claimId },
        update: {
          $set: {
            status: redemptionEntryStatusAfterPayout(remainingUnits),
            units: remainingUnits,
            paidAmountAnchor: (entry.paidAmountAnchor ?? 0) + paidAmount,
            requestedAmountAnchor: remainingUnits * nav,
            updatedAt: now,
          },
          $unset: { processingStartedAt: "" },
        },
        note: "Finalize the original queue obligation after every cash and receipt leg",
      },
    ],
    event: { kind: "prop.traded", command: "fund_queued_redemption" },
  };
  if (
    !Number.isFinite(credit) ||
    credit <= 0 ||
    !Number.isFinite(paidAmount) ||
    paidAmount <= 0 ||
    (burnUnits && (!Number.isFinite(fund.unitSupply) || fund.unitSupply < units))
  )
    return false;
  const frozen = await indexFundRedemptionQueueCollection<ClaimedRedemption>(db).findOneAndUpdate(
    {
      _id: entry._id,
      status: "processing",
      settlementClaimId: claimId,
      payoutPlan: { $exists: false },
    },
    { $set: { payoutPlan: plan } },
    { returnDocument: "after" }
  );
  if (!frozen?.payoutPlan) return false;
  const result = await finish(db, frozen.payoutPlan);
  if (result.error || !["applied", "replayed"].includes(result.status)) {
    if (result.status === "rejected" && (await rejectedWithoutCash(db, frozen.payoutPlan.key))) {
      await indexFundRedemptionQueueCollection<Document>(db).updateOne(
        { _id: entry._id, settlementClaimId: claimId },
        {
          $set: { status: entry.status },
          $unset: {
            settlementClaimId: "",
            payoutPlan: "",
            processingStartedAt: "",
            processingTurn: "",
          },
        }
      );
      return false;
    }
    if (await refundRefusedPayout(db, frozen)) return false;
    throw new Error(result.error ?? "Queued payout requires recovery");
  }
  return true;
}
