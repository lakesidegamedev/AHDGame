/** Queued redemptions freeze cash, units and receipts before either balance changes. */
import type { Db, Document, Filter, ObjectId } from "mongodb";
import type { IndexFund, IndexFundRedemptionQueueEntry } from "@/lib/db/types/indexFund";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { MONEY_MOVE_COLLECTION } from "@/lib/banking/moneyMove";
import { resumeSettlement, settleTransition } from "@/lib/banking/settlementJournal";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import { redemptionEntryStatusAfterPayout } from "./fundRedemptionQueue";
import { recoverPayoutBatches, type PayoutBatchMarker } from "./queuedPayoutBatch";
import { indexFundRedemptionQueueCollection } from "@/lib/db/repositories/indexFundRedemptionQueue";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

import { holderCreditTarget } from "./queuedPayoutHolders";
import { payoutReceiptDocs, type QueuedPayoutAuditContext } from "./queuedPayoutReceipts";

export {
  holderCreditTarget,
  queuedRedemptionHolderKey,
  type HolderCreditTarget,
} from "./queuedPayoutHolders";
export {
  loadQueuedPayoutAuditContext,
  payoutReceiptDocs,
  payoutReceiptIds,
  type QueuedPayoutAuditContext,
} from "./queuedPayoutReceipts";

const QUEUE = "indexFundRedemptionQueue";
type PayoutJournalRecord = {
  _id: string;
  status: string;
  legs: { applied: boolean; refusal?: string }[];
};

export type ClaimedRedemption = IndexFundRedemptionQueueEntry & {
  settlementClaimId?: string;
  processingTurn?: number;
  payoutPlan?: BankingTransition & { legacyUnitsBurned?: number };
  /** Set while this claim is a member of a batched payout; see queuedPayoutBatch.ts. */
  payoutBatch?: PayoutBatchMarker;
};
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
    audit: QueuedPayoutAuditContext;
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
