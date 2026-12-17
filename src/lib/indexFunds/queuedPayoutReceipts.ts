import { createHash } from "node:crypto";
import { ObjectId, type Db, type Document } from "mongodb";
import { prepareAuditRecord } from "@/lib/audit/recordAudit";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import type { IndexFund } from "@/lib/db/types/indexFund";
import { buildTxDocs, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { deriveLedgerEntries } from "@/lib/ledger/deriveFromTx";
import { finalizeLedgerEntry } from "@/lib/ledger/emit";
import { resolveLedgerTurn } from "@/lib/ledger/ledgerTurn";
import type { ClaimedRedemption } from "./queuedPayoutSettlement";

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
    /** The turn whose closing snapshot holds cash settled under this context. */
    ledgerTurn,
  };
}
export type QueuedPayoutAuditContext = Awaited<ReturnType<typeof loadQueuedPayoutAuditContext>>;
function receiptId(key: string, kind: string) {
  return new ObjectId(createHash("sha256").update(`${key}:${kind}`).digest("hex").slice(0, 24));
}
/** Every receipt id one payout can publish under `receiptKey`, as strings. */
export function payoutReceiptIds(receiptKey: string): string[] {
  return ["fund", "audit", ...Array.from({ length: 8 }, (_, i) => `ledger:${i}`)].map((kind) =>
    String(receiptId(receiptKey, kind))
  );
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
  audit: QueuedPayoutAuditContext;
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
