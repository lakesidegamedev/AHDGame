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
import {
  assumeCorporateLoans,
  corporateLoanAssumptionCheck,
} from "@/lib/banking/corporateLoanAssumption";
import {
  prepareConstructionBorrowerTransfers,
  securedSiteMergeRefusal,
  settleConstructionBorrowerTransfers,
} from "@/lib/banking/constructionBorrowerTransfer";
import { consolidateOrTransferBankCharter } from "@/lib/banking/consolidateCharter";
import { bankConsolidationConflict } from "@/lib/banking/rules/bankCharterConsolidation";
import {
  cleanupShareMarketActivityForCorporationTargets,
  cleanupShareMarketActivityForCorporations,
} from "@/lib/corporations/cleanupShareMarketActivity";
import { transferCorporationInvestmentHoldings } from "@/lib/corporations/transferInvestmentHoldings";
import {
  stripSelfHeldFromStockSwapToHolders,
  wouldHoldingsTransferCreateControlCycle,
} from "@/lib/corporations/rules/investmentHoldingsTransfer";
import { acquirerOwnershipPercent } from "@/lib/corporations/corporateOwnership";
import {
  corporationWithReservedHoldings,
  loadReservedCorporatePositions,
  type ReservedCorporatePosition,
} from "@/lib/corporations/reservedCorporateHoldings";
import { recordCorporationExit } from "@/lib/corporations/exits/recordCorporationExit";
import { closeCeoTenure, openCeoTenure } from "@/lib/corporations/ceoHistory";
import { migrateUnlockedTechOnPrimaryTypeSwitch } from "@/lib/corporations/techTree/migrateUnlocksOnTypeSwitch";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { referenceValuation } from "@/lib/corporations/commands/acquisitions/referenceValuation";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { emitTx } from "@/lib/financialTxLog/emit";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { logger } from "@/lib/observability/logger";
import { groupMergeDebtBlockMessage } from "../rules/bondPayoff";
import {
  computeStockForStockCapTable,
  type CapTableHolder,
  type StockSwapCapTableResult,
} from "../rules/restructuring";

type PendingTransition = NonNullable<Corporation["pendingGroupTransitions"]>[number];
type TransitionOutcome = "completed" | "aborted";

const MAX_SETTLE_RETRY_ATTEMPTS = 3;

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

function isWhollyOwnedByParent(
  corp: Corporation,
  reserved: ReservedCorporatePosition[],
  parentId: ObjectId
): boolean {
  const effective = corporationWithReservedHoldings(corp, reserved);
  if ((effective.publicFloat ?? 0) > 0) return false;
  const pct = acquirerOwnershipPercent(parentId, effective);
  if (pct < 99.99) return false;
  for (const h of effective.shareholders ?? []) {
    if (!(h.shares > 0)) continue;
    if (!h.corporationId || !h.corporationId.equals(parentId)) return false;
  }
  return true;
}

/**
 * Removes a transition that can no longer complete, clears active margin drag
 * on surviving parties so the group is never soft-locked, and queues a parent
 * CEO notification explaining why the restructuring was cancelled.
 */
async function abortTransition(
  db: Db,
  parent: Corporation,
  tr: PendingTransition,
  reason: string,
  turn: number,
  now: Date,
  notifications: NotificationInput[]
): Promise<void> {
  const corps = corporationsCollection(db);
  const penaltyIds = [tr.fromCorpId, tr.toCorpId]
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));
  const penaltyField =
    tr.kind === "merge"
      ? "groupRestructuringPenalty.mergeUntilTurn"
      : "groupRestructuringPenalty.transferUntilTurn";

  await corps.updateOne(
    { _id: parent._id },
    {
      $pull: {
        pendingGroupTransitions: { id: tr.id },
        groupAdvisorySchedules: { id: tr.id },
      },
      $set: { updatedAt: now },
    }
  );
  if (penaltyIds.length > 0) {
    await corps.updateMany(
      { _id: { $in: penaltyIds } },
      { $unset: { [penaltyField]: "" }, $set: { updatedAt: now } }
    );
  }

  logger.warn("groupRestructuring", `aborted ${tr.kind} transition`, {
    transitionId: tr.id,
    turn,
    parentId: parent._id.toString(),
    fromCorpId: tr.fromCorpId,
    toCorpId: tr.toCorpId,
    reason,
  });

  if (parent.userId) {
    const label = tr.kind === "merge" ? "Subsidiary merger" : "Sector transfer";
    notifications.push({
      userId: parent.userId,
      type: "system",
      title: `${label} cancelled: ${tr.fromName} to ${tr.toName}`,
      message: `${label} from ${tr.fromName} to ${tr.toName} could not complete on turn ${turn}: ${reason}`,
      metadata: {
        corporationId: parent._id.toString(),
        transitionId: tr.id,
        kind: tr.kind,
      },
    });
  }
}

async function completeTransferTransition(
  db: Db,
  parent: Corporation,
  tr: Extract<PendingTransition, { kind: "transfer" }>,
  turn: number,
  now: Date,
  notifications: NotificationInput[]
): Promise<TransitionOutcome> {
  const parentId = parent._id;
  const corps = corporationsCollection(db);
  if (!ObjectId.isValid(tr.fromCorpId) || !ObjectId.isValid(tr.toCorpId)) {
    await abortTransition(
      db,
      parent,
      tr,
      "Invalid corporation reference.",
      turn,
      now,
      notifications
    );
    return "aborted";
  }
  const fromId = new ObjectId(tr.fromCorpId);
  const toId = new ObjectId(tr.toCorpId);
  const [fromCorp, toCorp] = await Promise.all([
    corps.findOne({ _id: fromId }),
    corps.findOne({ _id: toId }),
  ]);
  if (!fromCorp || !toCorp) {
    await abortTransition(
      db,
      parent,
      tr,
      "One of the corporations no longer exists.",
      turn,
      now,
      notifications
    );
    return "aborted";
  }
  if (fromCorp.countryOwnerId || toCorp.countryOwnerId) {
    await abortTransition(
      db,
      parent,
      tr,
      "A participating corporation became state-owned.",
      turn,
      now,
      notifications
    );
    return "aborted";
  }

  // Re-validate 100% parent ownership on every non-parent side before moving sectors.
  const [fromReserved, toReserved] = await Promise.all([
    fromId.equals(parentId) ? Promise.resolve([]) : loadReservedCorporatePositions(db, fromId),
    toId.equals(parentId) ? Promise.resolve([]) : loadReservedCorporatePositions(db, toId),
  ]);
  if (!fromId.equals(parentId) && !isWhollyOwnedByParent(fromCorp, fromReserved, parentId)) {
    await abortTransition(
      db,
      parent,
      tr,
      `${fromCorp.name} is no longer 100% owned by the parent corporation.`,
      turn,
      now,
      notifications
    );
    return "aborted";
  }
  if (!toId.equals(parentId) && !isWhollyOwnedByParent(toCorp, toReserved, parentId)) {
    await abortTransition(
      db,
      parent,
      tr,
      `${toCorp.name} is no longer 100% owned by the parent corporation.`,
      turn,
      now,
      notifications
    );
    return "aborted";
  }

  const sectorIds = tr.sectorIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  const sectors = await corporateSectorsCollection(db)
    .find({ _id: { $in: sectorIds }, corporationId: fromId })
    .toArray();
  if (sectors.length === 0) {
    await abortTransition(
      db,
      parent,
      tr,
      "None of the scheduled sectors remain on the source corporation.",
      turn,
      now,
      notifications
    );
    return "aborted";
  }

  const prepared = await prepareConstructionBorrowerTransfers(db, {
    sectors,
    toId,
    toCurrency: resolveCorpLiquidCurrencyCode(toCorp) ?? undefined,
    operationKey: `group-transfer:${tr.id}`,
    turn,
  });
  if (!prepared.ok) {
    await abortTransition(db, parent, tr, prepared.error, turn, now, notifications);
    return "aborted";
  }
  const constructionPlan = prepared.plan;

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
  await settleConstructionBorrowerTransfers(db, constructionPlan);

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
  return "completed";
}

async function completeMergeTransition(
  db: Db,
  parent: Corporation,
  tr: Extract<PendingTransition, { kind: "merge" }>,
  turn: number,
  now: Date,
  notifications: NotificationInput[]
): Promise<TransitionOutcome> {
  const parentId = parent._id;
  const corps = corporationsCollection(db);
  if (tr.feePaid === false) {
    await abortTransition(
      db,
      parent,
      tr,
      "Merger restructuring fee was not completed.",
      turn,
      now,
      notifications
    );
    return "aborted";
  }
  if (!ObjectId.isValid(tr.fromCorpId) || !ObjectId.isValid(tr.toCorpId)) {
    await abortTransition(
      db,
      parent,
      tr,
      "Invalid corporation reference.",
      turn,
      now,
      notifications
    );
    return "aborted";
  }
  const fromId = new ObjectId(tr.fromCorpId);
  const toId = new ObjectId(tr.toCorpId);
  const toIsParent = toId.equals(parentId);
  const [fromCorp, toCorp] = await Promise.all([
    corps.findOne({ _id: fromId }),
    corps.findOne({ _id: toId }),
  ]);
  if (!fromCorp || !toCorp) {
    await abortTransition(
      db,
      parent,
      tr,
      "One of the merging corporations no longer exists.",
      turn,
      now,
      notifications
    );
    return "aborted";
  }
  if (fromCorp.countryOwnerId || toCorp.countryOwnerId) {
    await abortTransition(
      db,
      parent,
      tr,
      "A participating corporation became state-owned.",
      turn,
      now,
      notifications
    );
    return "aborted";
  }

  // Re-validate parent ownership and cap-table safety at settlement before moving any assets.
  const [fromReserved, toReserved] = await Promise.all([
    loadReservedCorporatePositions(db, fromId),
    toIsParent ? Promise.resolve([]) : loadReservedCorporatePositions(db, toId),
  ]);
  const fromEffective = corporationWithReservedHoldings(fromCorp, fromReserved);
  const toEffective = toIsParent ? toCorp : corporationWithReservedHoldings(toCorp, toReserved);
  const fromPct = acquirerOwnershipPercent(parentId, fromEffective);
  const toPct = toIsParent ? 100 : acquirerOwnershipPercent(parentId, toEffective);
  if (fromPct <= 50) {
    await abortTransition(
      db,
      parent,
      tr,
      `Parent corporation no longer holds majority voting control of ${fromCorp.name}.`,
      turn,
      now,
      notifications
    );
    return "aborted";
  }
  if (!toIsParent && toPct <= 50) {
    await abortTransition(
      db,
      parent,
      tr,
      `Parent corporation no longer holds majority voting control of ${toCorp.name}.`,
      turn,
      now,
      notifications
    );
    return "aborted";
  }

  if (tr.dealMode !== "stock") {
    if (!isWhollyOwnedByParent(fromCorp, fromReserved, parentId)) {
      await abortTransition(
        db,
        parent,
        tr,
        `Minority shareholders appeared on ${fromCorp.name} during the merge window; aborting to protect their equity.`,
        turn,
        now,
        notifications
      );
      return "aborted";
    }
  } else if (toIsParent || (toCorp.isPrivate && tr.design?.isPrivate !== false)) {
    await abortTransition(
      db,
      parent,
      tr,
      "Stock-for-stock rollover requires a public surviving subsidiary.",
      turn,
      now,
      notifications
    );
    return "aborted";
  }

  const bankConflict = bankConsolidationConflict(fromCorp, toCorp);
  if (bankConflict) {
    await abortTransition(db, parent, tr, bankConflict, turn, now, notifications);
    return "aborted";
  }

  const [fromVal, toVal] = await Promise.all([
    referenceValuation(db, fromCorp),
    referenceValuation(db, toCorp),
  ]);
  if (fromVal.debtAnchor > 0 || (fromCorp.liquidCapital ?? 0) < 0) {
    const imfDebtLocal = Math.max(0, fromCorp.imfFacilityPrincipalOutstanding ?? 0);
    const imfDebtAnchor =
      imfDebtLocal > 0
        ? corpLiquidCapitalToAnchor(imfDebtLocal, fromCorp, await getCorpFxRate(db, fromCorp))
        : 0;
    const rawBondDebt = fromVal.debtAnchor - imfDebtAnchor;
    const bondDebtAnchor = rawBondDebt > 1e-6 ? rawBondDebt : 0;
    const debtReason =
      groupMergeDebtBlockMessage({
        corpName: fromCorp.name,
        bondCount: bondDebtAnchor > 0 ? 1 : 0,
        bondDebtAnchor,
        imfDebtAnchor,
        liquidCapital: fromCorp.liquidCapital ?? 0,
      }) ?? `${fromCorp.name} accrued debt or negative cash during the merge window.`;
    await abortTransition(db, parent, tr, debtReason, turn, now, notifications);
    return "aborted";
  }

  const holdsOtherCorp = await corps.findOne(
    {
      "shareholders.corporationId": fromId,
      _id: { $nin: [fromId, toId] },
    },
    { projection: { _id: 1 } }
  );
  if (holdsOtherCorp) {
    const allCorps = await corps
      .find(
        {},
        { projection: { _id: 1, totalShares: 1, superShareMultiplier: 1, shareholders: 1 } }
      )
      .toArray();
    const createsCycle = wouldHoldingsTransferCreateControlCycle({
      fromCorpId: fromId.toString(),
      toCorpId: toId.toString(),
      corporations: allCorps.map((c) => ({
        id: c._id.toString(),
        totalShares: c.totalShares ?? 0,
        superShareMultiplier: c.superShareMultiplier,
        shareholders: (c.shareholders ?? []).map((sh) => ({
          corporationId: sh.corporationId?.toString(),
          shares: sh.shares ?? 0,
          superShares: sh.superShares,
        })),
      })),
    });
    if (createsCycle) {
      await abortTransition(
        db,
        parent,
        tr,
        "Transferring investment holdings would create a circular ownership loop.",
        turn,
        now,
        notifications
      );
      return "aborted";
    }
  }

  const loanRefusal = await corporateLoanAssumptionCheck(db, {
    fromId,
    toCurrency: resolveCorpLiquidCurrencyCode(toCorp) ?? undefined,
  });
  if (loanRefusal) {
    await abortTransition(db, parent, tr, loanRefusal, turn, now, notifications);
    return "aborted";
  }

  let swapped: StockSwapCapTableResult | null = null;
  if (tr.dealMode === "stock" && !toIsParent) {
    const cleanedTo = stripSelfHeldFromStockSwapToHolders({
      fromKey: `corp:${fromId.toString()}`,
      toHolders: toCapTableHolders(toCorp.shareholders),
      toPublicFloat: toCorp.publicFloat ?? 0,
    });
    swapped = computeStockForStockCapTable({
      toTotalShares: toCorp.totalShares,
      toPublicFloat: cleanedTo.toPublicFloat,
      toHolders: cleanedTo.toHolders,
      toValuationAnchor: Math.max(1, toVal.valuationAnchor),
      fromTotalShares: fromCorp.totalShares,
      fromPublicFloat: fromCorp.publicFloat ?? 0,
      fromHolders: toCapTableHolders(fromCorp.shareholders),
      fromValuationAnchor: Math.max(1, fromVal.valuationAnchor),
      parentHolderKey: `corp:${parentId.toString()}`,
      superShareMultiplier: toCorp.superShareMultiplier,
    });
    if (!(swapped.parentVotingPct > 50)) {
      await abortTransition(
        db,
        parent,
        tr,
        `Stock-for-stock share rollover would leave parent voting control at ${swapped.parentVotingPct.toFixed(1)}% (must stay above 50%).`,
        turn,
        now,
        notifications
      );
      return "aborted";
    }
  }

  const sectors = await corporateSectorsCollection(db).find({ corporationId: fromId }).toArray();
  const securedMergeErr = await securedSiteMergeRefusal(db, sectors, toId, undefined, {
    allowFinancedDonorFold: true,
  });
  if (securedMergeErr) {
    await abortTransition(db, parent, tr, securedMergeErr, turn, now, notifications);
    return "aborted";
  }
  const prepared = await prepareConstructionBorrowerTransfers(db, {
    sectors,
    toId,
    toCurrency: resolveCorpLiquidCurrencyCode(toCorp) ?? undefined,
    operationKey: `group-merge:${tr.id}`,
    turn,
  });
  if (!prepared.ok) {
    await abortTransition(db, parent, tr, prepared.error, turn, now, notifications);
    return "aborted";
  }
  const constructionPlan = prepared.plan;

  // 1. Consolidate or transfer bank charter before touching the shell.
  if (fromCorp.bankCharter) {
    const bankRes = await consolidateOrTransferBankCharter(db, fromId, toId, turn, now);
    if (!bankRes.ok) {
      await settleConstructionBorrowerTransfers(db, constructionPlan);
      await abortTransition(db, parent, tr, bankRes.error, turn, now, notifications);
      return "aborted";
    }
  }

  // 2. Relocate sectors, extraction contracts, and corporate loans.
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
  await settleConstructionBorrowerTransfers(db, constructionPlan);
  await assumeExtractionContracts(db, { fromId, toId, now });
  await assumeCorporateLoans(db, { fromId, toId });

  // 3. Relocate shell liquid cash idempotently (FX-converted, conserved).
  // Claim cash on the absorbed shell before crediting the survivor so retries
  // after a mid-settlement error never duplicate liquid capital.
  const survivorAlreadySettled = (toCorp.settledMergeTransitionIds ?? []).includes(tr.id);
  const shellCashLocal =
    Math.max(0, fromCorp.liquidCapital ?? 0) + Math.max(0, fromCorp.shareEscrowBalance ?? 0);
  let shellCashDestLocal = 0;
  if (!survivorAlreadySettled && shellCashLocal > 0) {
    const claimCash = await corps.updateOne(
      { _id: fromId, settledMergeCashTransitionId: { $ne: tr.id } },
      {
        $set: {
          liquidCapital: 0,
          shareEscrowBalance: 0,
          settledMergeCashTransitionId: tr.id,
          updatedAt: now,
        },
      }
    );
    if (claimCash.modifiedCount > 0) {
      const shellCashAnchor = corpLiquidCapitalToAnchor(shellCashLocal, fromCorp, srcFx);
      if (shellCashAnchor > 0) {
        shellCashDestLocal = Math.round(anchorToCorpLiquidCapital(shellCashAnchor, toCorp, destFx));
      }
    }
  }

  // 4. Apply stock-for-stock cap table update (pre-validated above).
  const toSet: Record<string, unknown> = {
    lastGroupMergeTurn: turn,
    updatedAt: now,
  };
  const toUnset: Record<string, ""> = {
    "groupRestructuringPenalty.mergeUntilTurn": "",
  };
  const toInc: Record<string, number> = {};

  if (swapped) {
    toSet.totalShares = swapped.totalShares;
    toSet.publicFloat = swapped.publicFloat;
    toSet.shareholders = swapped.holders.map((h) =>
      shareholderFromKey(h.key, h.shares, h.superShares)
    );
    toSet.isPrivate = false;
  }

  // 5. Apply resulting corporation design (subsidiary -> subsidiary merges).
  let switchedCeoFromAbsorbed = false;
  if (tr.design && !toIsParent) {
    toSet.name = tr.design.name;
    if (tr.design.brandColor) toSet.brandColor = tr.design.brandColor;
    toSet.type = tr.design.primaryType;
    toSet.secondaryType = tr.design.secondaryType;
    if (tr.design.primaryType !== toCorp.type) {
      const gs = await gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { startingYear: 1, currentYear: 1 } }
      );
      const startingYear = gs?.startingYear ?? STARTING_YEAR;
      const currentYear = gs?.currentYear ?? startingYear + Math.floor((turn - 1) / TURNS_PER_YEAR);
      const migration = migrateUnlockedTechOnPrimaryTypeSwitch(
        toCorp.unlockedTechNodeIds,
        toCorp.type,
        tr.design.primaryType,
        currentYear,
        toCorp.techDecadeLane
      );
      toSet.unlockedTechNodeIds = migration.unlockedTechNodeIds;
      for (const decadeId of migration.clearDecadeLaneIds) {
        toUnset[`techDecadeLane.${decadeId}`] = "";
        toUnset[`techDecadeChosenTurn.${decadeId}`] = "";
      }
      const mkt = Math.min(
        migration.strengthGrantReversal.marketingStrength,
        toCorp.marketingStrength ?? 0
      );
      const logi = Math.min(
        migration.strengthGrantReversal.logisticsStrength,
        toCorp.logisticsStrength ?? 0
      );
      if (mkt > 0) toInc.marketingStrength = -mkt;
      if (logi > 0) toInc.logisticsStrength = -logi;
    }
    if (tr.design.dividendFloorPct >= 0) {
      toSet.parentDividendFloorPct = tr.design.dividendFloorPct;
      toSet.parentDividendFloorSetByCorpId = parentId;
    }
    if (tr.design.directiveSource === "from" && fromCorp.groupDirection) {
      toSet.groupDirection = fromCorp.groupDirection;
    }
    if (tr.design.ceoSource === "from" && fromCorp.ceoId) {
      switchedCeoFromAbsorbed = true;
      toSet.ceoId = fromCorp.ceoId;
      toSet.ceoType = fromCorp.ceoType;
      toSet.userId = fromCorp.userId;
      toSet.caretakerCeo = fromCorp.caretakerCeo;
      if (fromCorp.ceoType === "npp") {
        if (fromCorp.ceoPay) toSet.ceoPay = fromCorp.ceoPay;
        if (fromCorp.ceoSalary != null) toSet.ceoSalary = fromCorp.ceoSalary;
      }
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

  if (!survivorAlreadySettled) {
    const sourceReserve = fromCorp.operatingReserveBalance ?? 0;
    if (sourceReserve > 0) {
      toInc.operatingReserveBalance = anchorToCorpLiquidCapital(
        corpLiquidCapitalToAnchor(sourceReserve, fromCorp, srcFx),
        toCorp,
        destFx
      );
    }
    if (switchedCeoFromAbsorbed && fromCorp.ceoId) {
      if (toCorp.ceoId && !toCorp.ceoId.equals(fromCorp.ceoId)) {
        await closeCeoTenure(db, toId, { holderId: toCorp.ceoId, turn });
      }
      const nextCeoType =
        fromCorp.ceoType === "npp" || fromCorp.ceoType === "imperial"
          ? fromCorp.ceoType
          : "character";
      await openCeoTenure(db, toId, { holderId: fromCorp.ceoId, ceoType: nextCeoType, turn });
      const refreshedTo = await corps.findOne(
        { _id: toId },
        { projection: { ceoHistory: 1, groupDirection: 1 } }
      );
      const nextTenureKey = JSON.stringify([
        refreshedTo?.ceoHistory?.length ?? 0,
        refreshedTo?.ceoHistory?.at(-1)?.startTurn ?? null,
        refreshedTo?.ceoHistory?.at(-1)?.endTurn ?? null,
      ]);
      const carriedDirection =
        (toSet.groupDirection as Corporation["groupDirection"] | undefined) ??
        refreshedTo?.groupDirection ??
        toCorp.groupDirection;
      if (carriedDirection) {
        toSet.groupDirection = {
          ...carriedDirection,
          ceoId: fromCorp.ceoId.toString(),
          ceoTenureKey: nextTenureKey,
        };
      }
    }

    if (shellCashDestLocal > 0) {
      toInc.liquidCapital = shellCashDestLocal;
    }
    // The merge design may give the survivor the absorbed corporation's
    // ticker; the absorbed document still holds it until the shell is deleted
    // below. Release it first so the partial unique index on tickerSymbol does
    // not reject the survivor update with E11000.
    const nextTicker = toSet.tickerSymbol;
    if (
      typeof nextTicker === "string" &&
      fromCorp.tickerSymbol &&
      fromCorp.tickerSymbol.toUpperCase() === nextTicker.toUpperCase()
    ) {
      await corps.updateOne({ _id: fromId }, { $unset: { tickerSymbol: "" } });
    }
    const updateSurvivor: Record<string, unknown> = {
      $set: toSet,
      $unset: toUnset,
      $addToSet: { settledMergeTransitionIds: tr.id },
    };
    if (Object.keys(toInc).length > 0) {
      updateSurvivor.$inc = toInc;
    }
    const survivorRes = await corps.updateOne(
      { _id: toId, settledMergeTransitionIds: { $ne: tr.id } },
      updateSurvivor
    );

    if (survivorRes.modifiedCount > 0 && shellCashDestLocal > 0) {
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
  }

  // Transfer absorbed investment holdings (shares, held bonds, index fund units,
  // IMF receivables) after survivor identity/cap-table updates so self-held
  // share handling reflects the survivor's final public/private status.
  await transferCorporationInvestmentHoldings(db, { fromId, toId, now });

  // 6. Retire absorbed corporation shell and clear transition from parent.
  const forexEnabled = await isForexEnabled();
  await cleanupShareMarketActivityForCorporations(db, [fromId], now, forexEnabled);
  await cleanupShareMarketActivityForCorporationTargets(db, [fromId], now, forexEnabled);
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
  return "completed";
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
): Promise<{
  mergesCompleted: number;
  transfersCompleted: number;
  aborted: number;
  failed: number;
  schedulesPruned: number;
}> {
  let mergesCompleted = 0;
  let transfersCompleted = 0;
  let aborted = 0;
  let failed = 0;
  const bulkOps: AnyBulkWriteOperation<Corporation>[] = [];
  const notifications: NotificationInput[] = [];
  let schedulesPruned = 0;

  for (const corp of corporations) {
    const due = (corp.pendingGroupTransitions ?? []).filter((t) => t.endsTurn <= turn);
    for (const tr of due) {
      try {
        if (tr.kind === "transfer") {
          const outcome = await completeTransferTransition(db, corp, tr, turn, now, notifications);
          if (outcome === "completed") transfersCompleted += 1;
          else aborted += 1;
        } else if (tr.kind === "merge") {
          const outcome = await completeMergeTransition(db, corp, tr, turn, now, notifications);
          if (outcome === "completed") mergesCompleted += 1;
          else aborted += 1;
        }
      } catch (err) {
        const nextAttempts = (tr.failedAttempts ?? 0) + 1;
        logger.error(
          "groupRestructuring",
          `unexpected error settling ${tr.kind} transition ${tr.id} (attempt ${nextAttempts}/${MAX_SETTLE_RETRY_ATTEMPTS})`,
          err
        );
        if (nextAttempts >= MAX_SETTLE_RETRY_ATTEMPTS) {
          await abortTransition(
            db,
            corp,
            tr,
            "Settlement failed repeatedly after an unexpected error.",
            turn,
            now,
            notifications
          );
          aborted += 1;
        } else {
          failed += 1;
          bulkOps.push({
            updateOne: {
              filter: { _id: corp._id },
              update: {
                $set: {
                  "pendingGroupTransitions.$[t].failedAttempts": nextAttempts,
                  updatedAt: now,
                },
              },
              arrayFilters: [{ "t.id": tr.id }],
            },
          });
        }
      }
    }

    const schedules = corp.groupAdvisorySchedules;
    if (schedules && schedules.some((s) => s.endTurn <= turn)) {
      const kept = schedules.filter((s) => s.endTurn > turn);
      schedulesPruned += 1;
      bulkOps.push({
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

  if (bulkOps.length > 0) {
    await corporationsCollection(db).bulkWrite(bulkOps);
  }
  if (notifications.length > 0) {
    await createNotifications(notifications, db);
  }

  return {
    mergesCompleted,
    transfersCompleted,
    aborted,
    failed,
    schedulesPruned,
  };
}
