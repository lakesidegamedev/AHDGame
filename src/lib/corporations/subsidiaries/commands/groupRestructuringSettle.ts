/**
 * Turn-engine settlement for timed subsidiary group mergers and bidirectional
 * sector transfers, plus pruning of completed financial_services advisory
 * schedules. Fast-paths to zero DB writes when nothing is due.
 */
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Corporation, Shareholder } from "@/lib/db/types";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { moveSectorToCorp } from "@/lib/corporations/moveSector";
import { assumeExtractionContracts } from "@/lib/extraction/assumeExtractionContracts";
import { assumeCorporateLoans } from "@/lib/banking/corporateLoanAssumption";
import {
  prepareConstructionBorrowerTransfers,
  settleConstructionBorrowerTransfers,
} from "@/lib/banking/constructionBorrowerTransfer";
import { consolidateOrTransferBankCharter } from "@/lib/banking/consolidateCharter";
import { cleanupShareMarketActivityForCorporations } from "@/lib/corporations/cleanupShareMarketActivity";
import { recordCorporationExit } from "@/lib/corporations/exits/recordCorporationExit";
import { referenceValuation } from "@/lib/corporations/commands/acquisitions/referenceValuation";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { emitTx } from "@/lib/financialTxLog/emit";
import { computeStockForStockCapTable, type CapTableHolder } from "../rules/restructuring";

type PendingTransition = NonNullable<Corporation["pendingGroupTransitions"]>[number];

function holderKeyOf(h: Shareholder): string | null {
  if (h.characterId) return `char:${h.characterId.toString()}`;
  if (h.imperialCharacterId) return `imp:${h.imperialCharacterId.toString()}`;
  if (h.corporationId) return `corp:${h.corporationId.toString()}`;
  if (h.fundId) return `fund:${h.fundId.toString()}`;
  if (h.nppId) return `npp:${h.nppId.toString()}`;
  return null;
}

function shareholderFromKey(
  key: string,
  shares: number,
  superShares: number | undefined
): Shareholder {
  const [prefix, id] = key.split(":");
  const oid = new ObjectId(id);
  const base: Shareholder = {
    shares,
    ...(superShares && superShares > 0 ? { superShares } : {}),
  };
  if (prefix === "char") base.characterId = oid;
  else if (prefix === "imp") base.imperialCharacterId = oid;
  else if (prefix === "corp") base.corporationId = oid;
  else if (prefix === "fund") base.fundId = oid;
  else if (prefix === "npp") base.nppId = oid;
  return base;
}

function toCapTableHolders(holders: readonly Shareholder[] | undefined): CapTableHolder[] {
  const out: CapTableHolder[] = [];
  for (const h of holders ?? []) {
    if (!(h.shares > 0)) continue;
    const key = holderKeyOf(h);
    if (!key) continue;
    out.push({
      key,
      shares: h.shares,
      ...(h.superShares && h.superShares > 0 ? { superShares: h.superShares } : {}),
    });
  }
  return out;
}

async function completeTransferTransition(
  db: Db,
  parentId: ObjectId,
  tr: Extract<PendingTransition, { kind: "transfer" }>,
  turn: number,
  now: Date
): Promise<boolean> {
  const corps = corporationsCollection(db);
  const fromId = new ObjectId(tr.fromCorpId);
  const toId = new ObjectId(tr.toCorpId);
  const [fromCorp, toCorp] = await Promise.all([
    corps.findOne({ _id: fromId }),
    corps.findOne({ _id: toId }),
  ]);
  if (!fromCorp || !toCorp) return false;

  const sectorIds = tr.sectorIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  const sectors = await corporateSectorsCollection(db)
    .find({ _id: { $in: sectorIds }, corporationId: fromId })
    .toArray();
  if (sectors.length === 0) return false;

  const prepared = await prepareConstructionBorrowerTransfers(db, {
    sectors,
    toId,
    toCurrency: resolveCorpLiquidCurrencyCode(toCorp) ?? undefined,
    operationKey: `group-transfer:${tr.id}`,
    turn,
  });
  const constructionPlan = prepared.ok ? prepared.plan : undefined;

  const [srcFx, destFx] = await Promise.all([
    getCorpFxRate(db, fromCorp),
    getCorpFxRate(db, toCorp),
  ]);
  const srcCurrency = resolveCorpLiquidCurrencyCode(fromCorp);
  const destCurrency = resolveCorpLiquidCurrencyCode(toCorp);

  for (const sector of sectors) {
    await moveSectorToCorp(
      db,
      sector,
      toId,
      srcCurrency,
      srcFx,
      destCurrency,
      destFx,
      now,
      constructionPlan
    );
  }
  if (constructionPlan) {
    await settleConstructionBorrowerTransfers(db, constructionPlan);
  }

  await corps.updateMany(
    { _id: { $in: [fromId, toId] } },
    {
      $set: { lastGroupTransferTurn: turn, updatedAt: now },
      $unset: { "groupRestructuringPenalty.transferUntilTurn": "" },
    }
  );
  await corps.updateOne(
    { _id: parentId },
    { $pull: { pendingGroupTransitions: { id: tr.id } }, $set: { updatedAt: now } }
  );
  return true;
}

async function completeMergeTransition(
  db: Db,
  parentId: ObjectId,
  tr: Extract<PendingTransition, { kind: "merge" }>,
  turn: number,
  now: Date
): Promise<boolean> {
  const corps = corporationsCollection(db);
  const fromId = new ObjectId(tr.fromCorpId);
  const toId = new ObjectId(tr.toCorpId);
  const [fromCorp, toCorp] = await Promise.all([
    corps.findOne({ _id: fromId }),
    corps.findOne({ _id: toId }),
  ]);
  if (!fromCorp || !toCorp) return false;

  // 1. Consolidate or transfer bank charter before touching the shell.
  if (fromCorp.bankCharter) {
    const bankRes = await consolidateOrTransferBankCharter(db, fromId, toId, turn, now);
    if (!bankRes.ok) {
      throw new Error(bankRes.error);
    }
  }

  // 2. Relocate sectors, extraction contracts, and corporate loans.
  const sectors = await corporateSectorsCollection(db).find({ corporationId: fromId }).toArray();
  const prepared = await prepareConstructionBorrowerTransfers(db, {
    sectors,
    toId,
    toCurrency: resolveCorpLiquidCurrencyCode(toCorp) ?? undefined,
    operationKey: `group-merge:${tr.id}`,
    turn,
  });
  const constructionPlan = prepared.ok ? prepared.plan : undefined;
  const [srcFx, destFx] = await Promise.all([
    getCorpFxRate(db, fromCorp),
    getCorpFxRate(db, toCorp),
  ]);
  const srcCurrency = resolveCorpLiquidCurrencyCode(fromCorp);
  const destCurrency = resolveCorpLiquidCurrencyCode(toCorp);

  for (const sector of sectors) {
    await moveSectorToCorp(
      db,
      sector,
      toId,
      srcCurrency,
      srcFx,
      destCurrency,
      destFx,
      now,
      constructionPlan
    );
  }
  if (constructionPlan) {
    await settleConstructionBorrowerTransfers(db, constructionPlan);
  }
  await assumeExtractionContracts(db, { fromId, toId, now });
  await assumeCorporateLoans(db, { fromId, toId });

  // 3. Relocate shell liquid cash (FX-converted, conserved).
  const shellCashLocal =
    Math.max(0, fromCorp.liquidCapital ?? 0) + Math.max(0, fromCorp.shareEscrowBalance ?? 0);
  const shellCashAnchor = corpLiquidCapitalToAnchor(shellCashLocal, fromCorp, srcFx);
  const shellCashDestLocal =
    shellCashAnchor > 0
      ? Math.round(anchorToCorpLiquidCapital(shellCashAnchor, toCorp, destFx))
      : 0;

  // 4. Compute cap table update for stock-for-stock rollover (if applicable).
  const toSet: Record<string, unknown> = {
    lastGroupMergeTurn: turn,
    updatedAt: now,
  };
  const toUnset: Record<string, ""> = {
    "groupRestructuringPenalty.mergeUntilTurn": "",
  };

  if (tr.dealMode === "stock" && !toId.equals(parentId)) {
    const [fromVal, toVal] = await Promise.all([
      referenceValuation(db, fromCorp),
      referenceValuation(db, toCorp),
    ]);
    const swapped = computeStockForStockCapTable({
      toTotalShares: toCorp.totalShares,
      toPublicFloat: toCorp.publicFloat ?? 0,
      toHolders: toCapTableHolders(toCorp.shareholders),
      toValuationAnchor: Math.max(1, toVal.valuationAnchor),
      fromTotalShares: fromCorp.totalShares,
      fromPublicFloat: fromCorp.publicFloat ?? 0,
      fromHolders: toCapTableHolders(fromCorp.shareholders),
      fromValuationAnchor: Math.max(1, fromVal.valuationAnchor),
      parentHolderKey: `corp:${parentId.toString()}`,
      superShareMultiplier: toCorp.superShareMultiplier,
    });
    toSet.totalShares = swapped.totalShares;
    toSet.publicFloat = swapped.publicFloat;
    toSet.shareholders = swapped.holders.map((h) =>
      shareholderFromKey(h.key, h.shares, h.superShares)
    );
    toSet.isPrivate = false;
  }

  // 5. Apply resulting corporation design (subsidiary -> subsidiary merges).
  if (tr.design && !toId.equals(parentId)) {
    toSet.name = tr.design.name;
    if (tr.design.brandColor) toSet.brandColor = tr.design.brandColor;
    toSet.type = tr.design.primaryType;
    toSet.secondaryType = tr.design.secondaryType;
    if (tr.design.dividendFloorPct >= 0) {
      toSet.parentDividendFloorPct = tr.design.dividendFloorPct;
      toSet.parentDividendFloorSetByCorpId = parentId;
    }
    if (tr.design.directiveSource === "from" && fromCorp.groupDirection) {
      toSet.groupDirection = fromCorp.groupDirection;
    }
    if (tr.design.ceoSource === "from" && fromCorp.ceoId) {
      toSet.ceoId = fromCorp.ceoId;
      toSet.ceoType = fromCorp.ceoType;
      toSet.userId = fromCorp.userId;
      toSet.caretakerCeo = fromCorp.caretakerCeo;
    }
    if (tr.design.isPrivate && tr.dealMode !== "stock") {
      toSet.isPrivate = true;
      toSet.publicFloat = 0;
      toUnset.tickerSymbol = "";
    } else if (!tr.design.isPrivate) {
      toSet.isPrivate = false;
      if (tr.design.tickerSymbol) toSet.tickerSymbol = tr.design.tickerSymbol;
    }
  }

  const updateSurvivor: Record<string, unknown> = { $set: toSet, $unset: toUnset };
  if (shellCashDestLocal > 0) {
    updateSurvivor.$inc = { liquidCapital: shellCashDestLocal };
  }
  await corps.updateOne({ _id: toId }, updateSurvivor);

  if (shellCashDestLocal > 0) {
    await emitTx(db, {
      type: "corp_capital_injection",
      turn,
      createdAt: now,
      subjectType: "corporation",
      subjectId: toId,
      subjectName: (toSet.name as string) ?? toCorp.name,
      amount: shellCashDestLocal,
      currencyCode: destCurrency ?? "USD",
      counterpartyType: "corporation",
      counterpartyId: fromId,
      counterpartyName: fromCorp.name,
      meta: { kind: "group_merge_shell_cash", transitionId: tr.id },
    });
  }

  // 6. Retire absorbed corporation shell and clear transition from parent.
  const forexEnabled = await isForexEnabled();
  await cleanupShareMarketActivityForCorporations(db, [fromId], now, forexEnabled);
  await recordCorporationExit(db, fromCorp, {
    reason: "acquired",
    successorId: toId,
    turn,
    now,
  });
  await corps.deleteOne({ _id: fromId });
  await corps.updateOne(
    { _id: parentId },
    { $pull: { pendingGroupTransitions: { id: tr.id } }, $set: { updatedAt: now } }
  );
  return true;
}

/**
 * Completes all due subsidiary group mergers and sector transfers for `turn`,
 * and prunes expired `groupAdvisorySchedules`. Zero DB operations when nothing
 * is due or expired.
 */
export async function settleDueGroupTransitions(
  db: Db,
  corporations: readonly Corporation[],
  turn: number,
  now: Date
): Promise<{ mergesCompleted: number; transfersCompleted: number; schedulesPruned: number }> {
  let mergesCompleted = 0;
  let transfersCompleted = 0;
  const pruneOps: AnyBulkWriteOperation<Corporation>[] = [];

  for (const corp of corporations) {
    const due = (corp.pendingGroupTransitions ?? []).filter((t) => t.endsTurn <= turn);
    for (const tr of due) {
      if (tr.kind === "transfer") {
        const done = await completeTransferTransition(db, corp._id, tr, turn, now);
        if (done) transfersCompleted += 1;
      } else if (tr.kind === "merge") {
        const done = await completeMergeTransition(db, corp._id, tr, turn, now);
        if (done) mergesCompleted += 1;
      }
    }

    const schedules = corp.groupAdvisorySchedules;
    if (schedules && schedules.some((s) => s.endTurn < turn)) {
      const kept = schedules.filter((s) => s.endTurn >= turn);
      pruneOps.push({
        updateOne: {
          filter: { _id: corp._id },
          update:
            kept.length > 0
              ? { $set: { groupAdvisorySchedules: kept, updatedAt: now } }
              : { $unset: { groupAdvisorySchedules: "" }, $set: { updatedAt: now } },
        },
      });
    }
  }

  if (pruneOps.length > 0) {
    await corporationsCollection(db).bulkWrite(pruneOps);
  }

  return { mergesCompleted, transfersCompleted, schedulesPruned: pruneOps.length };
}
