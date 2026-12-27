/**
 * Subsidiary group restructuring initiation commands:
 * - startGroupMerge (stock-for-stock rollover or freeze-out cash buyout + design)
 * - startGroupSectorTransfer (bidirectional timed sector handoff)
 * - changeSubsidiaryFocus (parent-initiated primary/secondary specialization switch)
 */
import { randomUUID } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { Corporation, CorporateSector, EquityMarketPool } from "@/lib/db/types";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { controllerTransferBarrierError } from "@/lib/corporations/commands/acquisitions/controllerTransferBarrier";
import { referenceValuation } from "@/lib/corporations/commands/acquisitions/referenceValuation";
import { buildAcquisitionPayoutPlan } from "@/lib/corporations/commands/acquisitions/rules/acquisitionPayoutPlan";
import {
  applyAcquisitionLeg,
  claimAcquisitionSettlement,
  compensateAcquisitionSettlement,
  emitAcquisitionLegLedger,
  markAcquisitionApplied,
} from "@/lib/corporations/commands/acquisitions/acquisitionSettlement";
import { cleanupShareMarketActivityForCorporationTargets } from "@/lib/corporations/cleanupShareMarketActivity";
import { assertMergerClearance } from "@/lib/corporations/mergerReview/gate";
import { corporateCashEncumbered } from "@/lib/corporations/rules/discretionaryCash";
import { wouldHoldingsTransferCreateControlCycle } from "@/lib/corporations/rules/investmentHoldingsTransfer";
import {
  corporationWithReservedHoldings,
  loadReservedCorporatePositions,
  resolveControllingCorporateParent,
} from "@/lib/corporations/reservedCorporateHoldings";
import { acquirerOwnershipPercent } from "@/lib/corporations/corporateOwnership";
import { migrateUnlockedTechOnPrimaryTypeSwitch } from "@/lib/corporations/techTree/migrateUnlocksOnTypeSwitch";
import { allocateShareholderPool } from "@/lib/bonds/corporateBondDefault";
import { bankConsolidationConflict } from "@/lib/banking/rules/bankCharterConsolidation";
import { corporateLoanAssumptionCheck } from "@/lib/banking/corporateLoanAssumption";
import { securedSiteMergeRefusal } from "@/lib/banking/constructionBorrowerTransfer";
import { hasProtectedConstructionClaim } from "@/lib/banking/rules/constructionProperty";
import { constructionBorrowerTransferRefusal } from "@/lib/banking/rules/constructionBorrowerTransfer";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { getHomeCurrency } from "@/lib/currency/characterFunds";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { equityPoolCurrency } from "@/lib/equities/marketPool";
import {
  atomicallyDebitCorpLiquidCapital,
  refundCorpLiquidCapital,
} from "@/lib/financialTxLog/atomicCashGuard";
import { emitTx } from "@/lib/financialTxLog/emit";
import { creditTreasuryProceedsPaired } from "@/lib/nationalization/treasury";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { equityMarketPoolsCollection } from "@/lib/db/repositories/equityMarketPools";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";
import { isEligibleAsSubsidiaryParent } from "../helpers";
import { whollyOwnedBy } from "../sectorTransferSelection";
import { sectorTransferObligationRefusal } from "../sectorTransferObligations";
import { groupMergeDebtBlockMessage } from "../rules/bondPayoff";
import { executeParentBondPayoff, quoteSubsidiaryBondPayoff } from "./payoffSubsidiaryBonds";
import {
  GROUP_TRANSFER_COOLDOWN_TURNS,
  checkGroupMergeCooldown,
  groupCooldownRemaining,
  quoteGroupMerge,
  quoteGroupSectorTransfer,
  quoteSubsidiaryFocusChange,
  type AdvisoryFeeSplit,
} from "../rules/restructuring";

type Actor = { userId: string; activeCharacterId?: string | null };

function hasActiveTransitionOn(parent: Corporation, corpId: string): boolean {
  return (parent.pendingGroupTransitions ?? []).some(
    (t) => t.fromCorpId === corpId || t.toCorpId === corpId
  );
}

async function checkHoldingsTransferCycle(
  db: Db,
  fromId: ObjectId,
  toId: ObjectId
): Promise<string | null> {
  const corps = corporationsCollection(db);
  const holdsOtherCorp = await corps.findOne(
    {
      "shareholders.corporationId": fromId,
      _id: { $nin: [fromId, toId] },
    },
    { projection: { _id: 1 } }
  );
  if (!holdsOtherCorp) return null;

  const allCorps = await corps
    .find({}, { projection: { _id: 1, totalShares: 1, superShareMultiplier: 1, shareholders: 1 } })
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

  return createsCycle
    ? "Merging these corporations would create a circular ownership loop through their shareholdings."
    : null;
}

async function checkUpfrontLoanAndSiteTransfer(
  db: Db,
  fromCorp: Corporation,
  toCorp: Corporation
): Promise<string | null> {
  const toCurrency = resolveCorpLiquidCurrencyCode(toCorp) ?? undefined;
  const loanRefusal = await corporateLoanAssumptionCheck(db, {
    fromId: fromCorp._id,
    toCurrency,
  });
  if (loanRefusal) return loanRefusal;

  const fromSectors = await corporateSectorsCollection(db)
    .find(
      { corporationId: fromCorp._id },
      {
        projection: {
          _id: 1,
          corporationId: 1,
          stateId: 1,
          sectorType: 1,
          constructionFinancing: 1,
          constructionPropertyTransition: 1,
        },
      }
    )
    .toArray();
  if (fromSectors.length === 0) return null;

  for (const sector of fromSectors) {
    if (sector.constructionPropertyTransition) {
      return "A site in this merger is in the middle of another ownership change. Try again shortly.";
    }
  }

  const mergeRefusal = await securedSiteMergeRefusal(db, fromSectors, toCorp._id, undefined, {
    allowFinancedDonorFold: true,
  });
  if (mergeRefusal) return mergeRefusal;

  // An unfunded request awaiting the lender is withdrawn when the merge
  // executes, so only claims that move with their site refuse it here.
  const claimed = fromSectors.filter(
    (sector) =>
      hasProtectedConstructionClaim(sector) &&
      sector.constructionFinancing?.status !== "awaiting_approval"
  );
  if (claimed.length === 0) return null;

  const loanIds = claimed.flatMap((sector) => {
    const loanId = sector.constructionFinancing?.loanId;
    return loanId && ObjectId.isValid(loanId) ? [new ObjectId(loanId)] : [];
  });
  const loans =
    loanIds.length > 0
      ? await bankLoansCollection(db)
          .find({ _id: { $in: loanIds } })
          .toArray()
      : [];
  const loanById = new Map(loans.map((loan) => [String(loan._id), loan]));

  for (const sector of claimed) {
    const claim = sector.constructionFinancing!;
    const refusal = constructionBorrowerTransferRefusal({
      claim,
      loan: loanById.get(claim.loanId) ?? null,
      sectorId: sector._id.toHexString(),
      fromId: fromCorp._id.toHexString(),
      toId: toCorp._id.toHexString(),
      toCurrency,
    });
    if (refusal) return refusal;
  }

  return null;
}

/**
 * Debits the total restructuring fee from the parent, credits the regulatory
 * slice to the federal treasury, and appends the financial_services advisory
 * purchase schedule onto `parent.groupAdvisorySchedules`. When `guardedTransition`
 * is provided, the transition and schedule are pushed atomically under a
 * no-overlap guard before treasury credit, refunding the debit on conflict.
 */
async function chargeRestructuringFee(
  db: Db,
  input: {
    parent: Corporation;
    split: AdvisoryFeeSplit;
    startTurn: number;
    durationTurns: number;
    source: "merge" | "transfer" | "focus" | "spinoff";
    scheduleId: string;
    now: Date;
    meta: Record<string, unknown>;
    guardedTransition?: {
      transition: NonNullable<Corporation["pendingGroupTransitions"]>[number];
      involvedCorpIds: string[];
    };
  }
): Promise<SubsidiaryCommandResult<{ debitedLocal: number }>> {
  const {
    parent,
    split,
    startTurn,
    durationTurns,
    source,
    scheduleId,
    now,
    meta,
    guardedTransition,
  } = input;
  const safeTurns = Math.max(1, durationTurns);
  if (!(split.totalFeeAnchor > 0)) {
    if (guardedTransition) {
      const pushRes = await corporationsCollection(db).updateOne(
        {
          _id: parent._id,
          pendingGroupTransitions: {
            $not: {
              $elemMatch: {
                $or: [
                  { fromCorpId: { $in: guardedTransition.involvedCorpIds } },
                  { toCorpId: { $in: guardedTransition.involvedCorpIds } },
                ],
              },
            },
          },
        },
        {
          $push: { pendingGroupTransitions: guardedTransition.transition },
          $set: { updatedAt: now },
        }
      );
      if (pushRes.matchedCount === 0) {
        return fail(
          "One of these corporations already has a merger or sector transfer in progress.",
          409
        );
      }
    }
    return { ok: true, debitedLocal: 0 };
  }

  const fxRate = await getCorpFxRate(db, parent);
  const currency = resolveCorpLiquidCurrencyCode(parent) ?? "USD";
  const totalLocal = Math.round(anchorToCorpLiquidCapital(split.totalFeeAnchor, parent, fxRate));
  const regulatoryLocal = Math.min(
    totalLocal,
    Math.max(0, Math.round(anchorToCorpLiquidCapital(split.regulatoryAnchor, parent, fxRate)))
  );
  if (!Number.isSafeInteger(totalLocal) || totalLocal <= 0) {
    return fail("Fee conversion unavailable.", 409);
  }

  // Derive funded advisory spend from actual debited local units minus regulatory fee
  // so FX rounding never creates drift between parent cash and producer demand.
  const advisoryLocal = Math.max(0, totalLocal - regulatoryLocal);
  const fundedAdvisoryAnchor = corpLiquidCapitalToAnchor(advisoryLocal, parent, fxRate);
  const fundedRegulatoryAnchor = corpLiquidCapitalToAnchor(regulatoryLocal, parent, fxRate);
  const fundedAdvisoryPerTurnAnchor =
    fundedAdvisoryAnchor > 0 ? fundedAdvisoryAnchor / safeTurns : 0;
  const scheduleDoc =
    fundedAdvisoryPerTurnAnchor > 0
      ? {
          id: scheduleId,
          countryId: parent.countryId,
          startTurn: startTurn + 1,
          endTurn: startTurn + safeTurns,
          perTurnAnchor: fundedAdvisoryPerTurnAnchor,
          source,
        }
      : null;

  const debit = await atomicallyDebitCorpLiquidCapital(db, parent._id, totalLocal);
  if (!debit.ok) {
    return fail("The parent lacks funds to cover the restructuring fee.");
  }

  if (guardedTransition) {
    const pushedTransition = {
      ...guardedTransition.transition,
      advisoryPerTurnAnchor: fundedAdvisoryPerTurnAnchor,
    };
    const pushFields: Record<string, unknown> = {
      pendingGroupTransitions: pushedTransition,
    };
    if (scheduleDoc) pushFields.groupAdvisorySchedules = scheduleDoc;
    const pushRes = await corporationsCollection(db).updateOne(
      {
        _id: parent._id,
        pendingGroupTransitions: {
          $not: {
            $elemMatch: {
              $or: [
                { fromCorpId: { $in: guardedTransition.involvedCorpIds } },
                { toCorpId: { $in: guardedTransition.involvedCorpIds } },
              ],
            },
          },
        },
      },
      { $push: pushFields, $set: { updatedAt: now } }
    );
    if (pushRes.matchedCount === 0) {
      await refundCorpLiquidCapital(db, parent._id, totalLocal);
      return fail(
        "One of these corporations already has a merger or sector transfer in progress.",
        409
      );
    }
  } else if (scheduleDoc) {
    await corporationsCollection(db).updateOne(
      { _id: parent._id },
      {
        $push: { groupAdvisorySchedules: scheduleDoc },
        $set: { updatedAt: now },
      }
    );
  }

  if (regulatoryLocal > 0) {
    const paid = await creditTreasuryProceedsPaired(db, {
      countryId: parent.countryId,
      amountLocal: regulatoryLocal,
      now,
      flow: "incorporation_fee",
      key: `group-${source}:${scheduleId}:reg`,
      site: `subsidiary.group.${source}.regFee`,
    });
    if (paid > 0) {
      await emitTx(db, {
        type: "gov_tax_revenue",
        turn: startTurn,
        createdAt: now,
        subjectType: "government",
        countryId: parent.countryId,
        subjectName: `${parent.countryId} treasury`,
        amount: paid,
        currencyCode: currency,
        counterpartyType: "corporation",
        counterpartyId: parent._id,
        counterpartyName: parent.name,
        meta: { kind: `group_${source}_fee`, side: "regulatory_fee", ...meta },
      });
    }
  }

  await emitTx(db, {
    type: "corp_capital_seed",
    turn: startTurn,
    createdAt: now,
    subjectType: "corporation",
    subjectId: parent._id,
    subjectName: parent.name,
    amount: -totalLocal,
    balanceAfter: debit.newBalance,
    currencyCode: currency,
    counterpartyType: "government",
    counterpartyName: `${parent.countryId} restructuring & advisory`,
    meta: {
      kind: `group_${source}_fee`,
      advisoryAnchor: fundedAdvisoryAnchor,
      regulatoryAnchor: fundedRegulatoryAnchor,
      ...meta,
    },
  });

  return { ok: true, debitedLocal: totalLocal };
}

/**
 * Conserved freeze-out cash buyout of all non-parent minority shares and public
 * float on `target`, converting `target` into a 100%-owned subsidiary of `parent`.
 */
export async function executeMinorityFreezeOutBuyout(
  db: Db,
  parent: Corporation,
  target: Corporation,
  buyoutAnchor: number,
  turn: number,
  now: Date,
  opKey: string,
  options?: { convertToPrivate?: boolean }
): Promise<SubsidiaryCommandResult<{ paidAnchor: number }>> {
  if (!(buyoutAnchor > 0)) return { ok: true, paidAnchor: 0 };

  // Cancel open market activity targeting this subsidiary FIRST so escrowed
  // sell orders and listings return to shareholders before the cap table is read.
  const cleanupForexEnabled = await isForexEnabled();
  await cleanupShareMarketActivityForCorporationTargets(db, [target._id], now, cleanupForexEnabled);
  const refreshedTarget = await corporationsCollection(db).findOne({ _id: target._id });
  if (!refreshedTarget) {
    return fail("Target subsidiary was not found during buyout.", 404);
  }
  target = refreshedTarget;

  const parentShares = (target.shareholders ?? [])
    .filter((h) => h.corporationId?.equals(parent._id))
    .reduce((s, h) => s + Math.max(0, h.shares), 0);
  const nonParentHolders = (target.shareholders ?? []).filter(
    (h) => h.shares > 0 && !h.corporationId?.equals(parent._id)
  );
  const floatShares = Math.max(0, target.publicFloat ?? 0);
  const minorityShares = nonParentHolders.reduce((s, h) => s + h.shares, 0) + floatShares;
  if (!(minorityShares > 0)) return { ok: true, paidAnchor: 0 };

  const syntheticTarget: Corporation = {
    ...target,
    shareholders: nonParentHolders,
    publicFloat: floatShares,
    totalShares: minorityShares,
  };
  const allocation = allocateShareholderPool(syntheticTarget, buyoutAnchor, new Map());

  const charIds = allocation.characterRows
    .filter((r) => r.payout > 0 && !r.isImperial)
    .map((r) => new ObjectId(r.characterId));
  const imperialIds = allocation.characterRows
    .filter((r) => r.payout > 0 && r.isImperial)
    .map((r) => new ObjectId(r.characterId));
  const corpIds = allocation.corporationRows
    .filter((r) => r.payout > 0)
    .map((r) => new ObjectId(r.corporationId));
  const fundIds = allocation.fundRows
    .filter((r) => r.payout > 0)
    .map((r) => new ObjectId(r.fundId));
  const nppIds = allocation.nppRows.filter((r) => r.payout > 0).map((r) => new ObjectId(r.nppId));
  const floatPaid = Boolean(allocation.publicFloatRow && allocation.publicFloatRow.payout > 0);

  const [
    chars,
    imperials,
    creditors,
    funds,
    npps,
    treasury,
    equityPool,
    fxByCurrency,
    parentFxRate,
    forexEnabled,
  ] = await Promise.all([
    charIds.length
      ? charactersCollection(db)
          .find({ _id: { $in: charIds } })
          .toArray()
      : [],
    imperialIds.length
      ? imperialCharactersCollection(db)
          .find({ _id: { $in: imperialIds } })
          .toArray()
      : [],
    corpIds.length
      ? corporationsCollection(db)
          .find({ _id: { $in: corpIds } })
          .toArray()
      : [],
    fundIds.length
      ? indexFundsCollection(db)
          .find({ _id: { $in: fundIds } })
          .toArray()
      : [],
    nppIds.length
      ? getNppsCollection(db).then((c) =>
          c.find({ _id: { $in: nppIds } }, { projection: { _id: 1 } }).toArray()
        )
      : [],
    floatPaid
      ? federalBudgetCollection(db).findOne(
          { countryId: target.countryId },
          { projection: { _id: 1 } }
        )
      : null,
    floatPaid
      ? equityMarketPoolsCollection<EquityMarketPool>(db).findOne(
          { _id: equityPoolCurrency(target) },
          { projection: { _id: 1 } }
        )
      : null,
    loadFxRatesByCurrency(db),
    getCorpFxRate(db, parent),
    isForexEnabled(),
  ]);

  const currencyByHolderHex: Record<string, string> = {};
  for (const c of [...chars, ...imperials])
    currencyByHolderHex[c._id.toString()] = getHomeCurrency(c);
  const creditorByHolderHex: Record<
    string,
    { liquidCurrencyCode?: string | null; countryId?: string | null }
  > = {};
  for (const c of creditors) {
    creditorByHolderHex[c._id.toString()] = {
      liquidCurrencyCode: c.liquidCurrencyCode ?? null,
      countryId: (c.countryId as string | null) ?? null,
    };
  }

  const parentCurrency = resolveCorpLiquidCurrencyCode(parent) ?? "USD";
  const priceInParentCapital = Math.round(
    anchorToCorpLiquidCapital(buyoutAnchor, parent, parentFxRate)
  );
  const plan = buildAcquisitionPayoutPlan({
    offerHex: opKey,
    priceAnchor: buyoutAnchor,
    priceInAcquirerCapital: priceInParentCapital,
    acquirerHex: parent._id.toString(),
    acquirerName: parent.name,
    acquirerCurrency: parentCurrency,
    acquirerForCost: {
      liquidCurrencyCode: parent.liquidCurrencyCode ?? null,
      countryId: parent.countryId,
    },
    acquirerFxRate: parentFxRate,
    targetHex: target._id.toString(),
    targetName: target.name,
    targetCountryId: target.countryId,
    targetLiquidCurrencyCode: target.liquidCurrencyCode ?? null,
    allocation,
    currencyByHolderHex,
    creditorByHolderHex,
    fundsPresentHex: funds.map((f) => f._id.toString()),
    nppsPresentHex: npps.map((n) => n._id.toString()),
    treasuryPresent: treasury != null,
    equityPoolPresent: equityPool != null,
    fxByCurrency: Object.fromEntries(fxByCurrency.entries()),
    forexEnabled,
    shellCashAnchor: 0,
    shellCashInAcquirerCapital: 0,
    shellCashTargetLocal: 0,
    targetCurrency: resolveCorpLiquidCurrencyCode(target) ?? "USD",
    outcome: "subsidiary",
  });

  if (plan.unpayable.length > 0) {
    return fail(`Minority buyout blocked: ${plan.unpayable[0]!.reason}`, 409);
  }

  const buyoutId = new ObjectId();
  const targetCurrency = resolveCorpLiquidCurrencyCode(target) ?? "USD";
  const { settlement } = await claimAcquisitionSettlement(db, {
    offerId: buyoutId,
    acquirerHex: parent._id.toString(),
    targetHex: target._id.toString(),
    acquirerName: parent.name,
    targetName: target.name,
    priceAnchor: buyoutAnchor,
    priceInAcquirerCapital: priceInParentCapital,
    acquirerCurrency: parentCurrency,
    shellCashTargetLocal: 0,
    targetCurrency,
    outcome: "subsidiary",
    sectorTotal: 0,
    plan,
  });

  const debitIdx = settlement.legs.findIndex((l) => l.kind === "acquirer_debit");
  if (debitIdx >= 0) {
    const res = await applyAcquisitionLeg(db, settlement, debitIdx, now);
    if (res === "guard_failed" || res === "unpayable") {
      await compensateAcquisitionSettlement(db, settlement, {
        targetHex: target._id.toString(),
        turn,
        now,
        reason: "parent lacked funds for minority buyout",
      });
      return fail("The parent lacks funds for the minority buyout.");
    }
    await emitAcquisitionLegLedger(db, settlement, debitIdx, turn, now);
  }

  for (let i = 0; i < settlement.legs.length; i++) {
    if (i === debitIdx) continue;
    const res = await applyAcquisitionLeg(db, settlement, i, now);
    if (res === "applied" || res === "replayed") {
      await emitAcquisitionLegLedger(db, settlement, i, turn, now);
    }
  }

  await markAcquisitionApplied(db, settlement, {
    acquirerName: parent.name,
    targetName: target.name,
    priceAnchor: buyoutAnchor,
    sectorsMoved: 0,
    bankCharterTransferred: false,
    outcome: "subsidiary",
  });

  const nextTotal = Math.max(1, target.totalShares || parentShares + minorityShares);
  await corporationsCollection(db).updateOne(
    { _id: target._id },
    {
      $set: {
        shareholders: [
          {
            corporationId: parent._id,
            shares: nextTotal,
          },
        ],
        publicFloat: 0,
        totalShares: nextTotal,
        ...(options?.convertToPrivate ? { isPrivate: true } : {}),
        subsidiaryFormalizedAtTurn: target.subsidiaryFormalizedAtTurn ?? turn,
        updatedAt: now,
      },
    }
  );

  return { ok: true, paidAnchor: buyoutAnchor };
}

export interface StartGroupMergeInput {
  parent: Corporation;
  fromCorpId: string;
  toCorpId: string;
  dealMode: "stock" | "cash";
  /** Optional shortened merge duration (clamped to [12, baseTurns]). */
  targetTurns?: number;
  design?: {
    name: string;
    isPrivate: boolean;
    tickerSymbol?: string | null;
    brandColor?: string;
    primaryType: OperatingSectorType;
    secondaryType: OperatingSectorType | null;
    ceoSource: "to" | "from";
    dividendFloorPct: number;
    directiveSource: "to" | "from";
  };
  actor: Actor;
  turn: number;
  now: Date;
}

export async function startGroupMerge(
  db: Db,
  input: StartGroupMergeInput
): Promise<
  SubsidiaryCommandResult<{
    transitionId: string;
    endsTurn: number;
    bondPayoffAnchor?: number;
    bondsMatured?: number;
  }>
> {
  const { parent, actor, turn, now } = input;
  if (!isCeoActor(parent, actor) || !isEligibleAsSubsidiaryParent(parent)) {
    return fail("Only the parent corporation CEO can initiate a group merger.", 403);
  }
  if (!ObjectId.isValid(input.fromCorpId) || !ObjectId.isValid(input.toCorpId)) {
    return fail("Invalid corporation id.");
  }
  if (input.fromCorpId === input.toCorpId) {
    return fail("Choose two different companies to merge.");
  }
  if (input.fromCorpId === parent._id.toString()) {
    return fail("The parent corporation cannot be absorbed into a subsidiary.");
  }

  const corps = corporationsCollection(db);
  const fromId = new ObjectId(input.fromCorpId);
  const toId = new ObjectId(input.toCorpId);
  const toIsParent = toId.equals(parent._id);

  const [fromCorp, toCorp] = await Promise.all([
    corps.findOne({ _id: fromId }),
    toIsParent ? Promise.resolve(parent) : corps.findOne({ _id: toId }),
  ]);
  if (!fromCorp || !toCorp) return fail("One of the selected corporations was not found.", 404);
  if (fromCorp.countryOwnerId || toCorp.countryOwnerId) {
    return fail("State-owned corporations cannot be merged.");
  }

  const [fromReserved, toReserved] = await Promise.all([
    loadReservedCorporatePositions(db, fromCorp._id),
    toIsParent ? Promise.resolve([]) : loadReservedCorporatePositions(db, toCorp._id),
  ]);
  const fromPct = acquirerOwnershipPercent(
    parent._id,
    corporationWithReservedHoldings(fromCorp, fromReserved)
  );
  const toPct = toIsParent
    ? 100
    : acquirerOwnershipPercent(parent._id, corporationWithReservedHoldings(toCorp, toReserved));

  if (fromPct <= 50) {
    return fail(`Parent must control over 50% of ${fromCorp.name} to merge it.`);
  }
  if (!toIsParent && toPct <= 50) {
    return fail(`Parent must control over 50% of ${toCorp.name} to merge into it.`);
  }

  if (
    hasActiveTransitionOn(parent, fromCorp._id.toString()) ||
    hasActiveTransitionOn(parent, toCorp._id.toString())
  ) {
    return fail(
      "One of these corporations already has a merger or sector transfer in progress.",
      409
    );
  }

  const cooldown = checkGroupMergeCooldown({
    fromName: fromCorp.name,
    fromLastMergeTurn: fromCorp.lastGroupMergeTurn,
    toName: toCorp.name,
    toLastMergeTurn: toCorp.lastGroupMergeTurn,
    currentTurn: turn,
  });
  if (cooldown.blocked) {
    return fail(cooldown.reason!, 409);
  }

  for (const corp of [parent, fromCorp, toCorp]) {
    const barrier = await controllerTransferBarrierError(db, corp, turn, now);
    if (barrier) return fail(barrier, 403);
  }

  const bankConflict = bankConsolidationConflict(fromCorp, toCorp);
  if (bankConflict) return fail(bankConflict, 409);

  const cycleErr = await checkHoldingsTransferCycle(db, fromCorp._id, toCorp._id);
  if (cycleErr) return fail(cycleErr, 409);

  const loanSiteErr = await checkUpfrontLoanAndSiteTransfer(db, fromCorp, toCorp);
  if (loanSiteErr) return fail(loanSiteErr, 409);

  const [fromVal, toVal, bondQuote] = await Promise.all([
    referenceValuation(db, fromCorp),
    referenceValuation(db, toCorp),
    quoteSubsidiaryBondPayoff(db, fromCorp),
  ]);

  const imfDebtLocal = Math.max(0, fromCorp.imfFacilityPrincipalOutstanding ?? 0);
  const imfDebtAnchor =
    imfDebtLocal > 0
      ? corpLiquidCapitalToAnchor(imfDebtLocal, fromCorp, await getCorpFxRate(db, fromCorp))
      : 0;
  if (imfDebtAnchor > 0 || (fromCorp.liquidCapital ?? 0) < 0) {
    const debtBlock = groupMergeDebtBlockMessage({
      corpName: fromCorp.name,
      bondCount: 0,
      bondDebtAnchor: 0,
      imfDebtAnchor,
      liquidCapital: fromCorp.liquidCapital ?? 0,
    });
    if (debtBlock) {
      return fail(debtBlock);
    }
  }
  if (bondQuote.blockedReason) {
    return fail(bondQuote.blockedReason);
  }
  // If valuation reports bond debt with no live bond records to retire, refuse
  // rather than silently dropping an unretirable liability.
  const rawBondDebt = fromVal.debtAnchor - imfDebtAnchor;
  if (bondQuote.bondCount === 0 && rawBondDebt > 1e-6) {
    const debtBlock = groupMergeDebtBlockMessage({
      corpName: fromCorp.name,
      bondCount: 1,
      bondDebtAnchor: rawBondDebt,
      imfDebtAnchor: 0,
      liquidCapital: fromCorp.liquidCapital ?? 0,
    });
    if (debtBlock) {
      return fail(debtBlock);
    }
  }

  const clearance = await assertMergerClearance(db, toCorp, fromCorp, "agreedAcquisition", turn);
  if (!clearance.ok) return fail(clearance.error, clearance.status);

  const design = !toIsParent && input.design ? input.design : undefined;
  const takePrivate = toIsParent ? toCorp.isPrivate === true : design?.isPrivate === true;

  if (design) {
    const trimmedName = design.name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 80) {
      return fail("Combined corporation name must be between 2 and 80 characters.");
    }
    const allowedPrimary = new Set<OperatingSectorType>([toCorp.type, fromCorp.type]);
    if (!allowedPrimary.has(design.primaryType)) {
      return fail("Primary focus must match one of the merging corporations.");
    }
    if (design.secondaryType && design.secondaryType === design.primaryType) {
      return fail("Primary and secondary focus must be different.");
    }
    if (!design.isPrivate && design.tickerSymbol) {
      const cleanTicker = design.tickerSymbol.trim().toUpperCase();
      if (!/^[A-Z0-9]{2,6}$/.test(cleanTicker)) {
        return fail("Ticker must be 2 to 6 alphanumeric characters.");
      }
      const conflictTicker = await corps.findOne(
        {
          tickerSymbol: cleanTicker,
          _id: { $nin: [fromCorp._id, toCorp._id] },
        },
        { projection: { _id: 1 } }
      );
      if (conflictTicker) return fail(`Ticker ${cleanTicker} is already in use.`, 409);
    }
  }

  const quote = quoteGroupMerge({
    fromValuationAnchor: fromVal.valuationAnchor,
    toValuationAnchor: toVal.valuationAnchor,
    fromOwnershipPct: fromPct,
    toOwnershipPct: toPct,
    toIsParent,
    takePrivate,
    requestedDealMode: input.dealMode,
    fromHasActiveBank: fromCorp.bankCharter?.status === "active",
    toHasActiveBank: toCorp.bankCharter?.status === "active",
    fromBankCurrency: fromCorp.bankCharter?.currency ?? null,
    toBankCurrency: toCorp.bankCharter?.currency ?? null,
    targetTurns: input.targetTurns,
    fromBondPayoffAnchor: bondQuote.netPayoffAnchor,
  });

  if (quote.currencyConflict) {
    return fail("Cannot consolidate active banks in different currencies.", 409);
  }
  if (input.dealMode === "stock" && quote.hasMinority && !quote.stockAllowed) {
    return fail(
      quote.stockBlockReason ?? "Stock-for-stock rollover is not available for this pair."
    );
  }
  if (
    quote.effectiveMode === "stock" &&
    toCorp.isPrivate &&
    (!design || design.isPrivate || !(design.tickerSymbol?.trim() || toCorp.tickerSymbol))
  ) {
    return fail(
      "Enter a 2 to 6 character ticker symbol to list a private surviving subsidiary publicly."
    );
  }

  const transitionId = randomUUID();

  // Verify parent can afford total upfront (integration fee + buyout + bond payoff) before moving any money.
  const parentFx = await getCorpFxRate(db, parent);
  const totalUpfrontLocal = Math.round(
    anchorToCorpLiquidCapital(quote.totalUpfrontAnchor, parent, parentFx)
  );
  if ((parent.liquidCapital ?? 0) < totalUpfrontLocal) {
    return fail("The parent corporation does not have enough cash for this merger.");
  }
  if (totalUpfrontLocal > 0 && corporateCashEncumbered(parent)) {
    return fail(
      "The parent corporation has unpaid operating or tax arrears that must settle before starting a merger.",
      409
    );
  }

  const endsTurn = turn + quote.turns;
  const fromIdHex = fromCorp._id.toString();
  const toIdHex = toCorp._id.toString();
  const transition = {
    id: transitionId,
    kind: "merge" as const,
    fromCorpId: fromIdHex,
    toCorpId: toIdHex,
    fromName: fromCorp.name,
    toName: toCorp.name,
    dealMode: quote.effectiveMode,
    twoBanks: quote.twoBanks,
    startedTurn: turn,
    endsTurn,
    totalTurns: quote.turns,
    baseTurns: quote.baseTurns,
    baseIntegrationFeeAnchor: quote.integrationFeeAnchor,
    speedupFeeAnchor: quote.speedupFeeAnchor,
    marginPenaltyPts: quote.marginPenaltyPts,
    upfrontFeeAnchor: quote.advisory.totalFeeAnchor,
    buyoutPaidAnchor: 0,
    advisoryPerTurnAnchor: quote.advisory.advisoryPerTurnAnchor,
    feePaid: false,
    ...(design
      ? {
          design: {
            ...design,
            name: design.name.trim(),
            tickerSymbol: design.isPrivate
              ? null
              : (design.tickerSymbol?.trim().toUpperCase() ?? toCorp.tickerSymbol ?? null),
          },
        }
      : {}),
  };

  // Reserve the overlap lock before irreversible bond payoff or minority buyouts.
  const claimMergeSlot = await corps.updateOne(
    {
      _id: parent._id,
      pendingGroupTransitions: {
        $not: {
          $elemMatch: {
            $or: [
              { fromCorpId: { $in: [fromIdHex, toIdHex] } },
              { toCorpId: { $in: [fromIdHex, toIdHex] } },
            ],
          },
        },
      },
    },
    { $push: { pendingGroupTransitions: transition }, $set: { updatedAt: now } }
  );
  if (claimMergeSlot.matchedCount === 0) {
    return fail(
      "One of these corporations already has a merger or sector transfer in progress.",
      409
    );
  }
  const releaseMergeSlot = () =>
    corps.updateOne(
      { _id: parent._id },
      { $pull: { pendingGroupTransitions: { id: transitionId } }, $set: { updatedAt: now } }
    );

  let bondPayoffPaidAnchor = 0;
  let bondsMatured = 0;
  if (bondQuote.bondCount > 0) {
    const bondPayoff = await executeParentBondPayoff(db, {
      parent,
      target: fromCorp,
      fundingSource: "parent",
      turn,
      now,
    });
    if (!bondPayoff.ok) {
      await releaseMergeSlot();
      return bondPayoff;
    }
    bondPayoffPaidAnchor = bondPayoff.paidByParent;
    bondsMatured = bondPayoff.bondsMatured;
  }

  let buyoutPaidAnchor = 0;
  if (quote.effectiveMode === "cash") {
    const parentForBuyout =
      bondsMatured > 0 ? ((await corps.findOne({ _id: parent._id })) ?? parent) : parent;
    if (quote.fromBuyoutAnchor > 0) {
      const boughtFrom = await executeMinorityFreezeOutBuyout(
        db,
        parentForBuyout,
        fromCorp,
        quote.fromBuyoutAnchor,
        turn,
        now,
        `${transitionId}:from`
      );
      if (!boughtFrom.ok) {
        if (bondsMatured === 0) await releaseMergeSlot();
        return boughtFrom;
      }
      buyoutPaidAnchor += boughtFrom.paidAnchor;
    }
    if (!toIsParent && quote.toBuyoutAnchor > 0) {
      const freshParent = (await corps.findOne({ _id: parent._id })) ?? parentForBuyout;
      const boughtTo = await executeMinorityFreezeOutBuyout(
        db,
        freshParent,
        toCorp,
        quote.toBuyoutAnchor,
        turn,
        now,
        `${transitionId}:to`
      );
      if (!boughtTo.ok) {
        if (bondsMatured === 0 && buyoutPaidAnchor === 0) await releaseMergeSlot();
        return boughtTo;
      }
      buyoutPaidAnchor += boughtTo.paidAnchor;
    }
  }

  const freshParentForFee = (await corps.findOne({ _id: parent._id })) ?? parent;
  const feeRes = await chargeRestructuringFee(db, {
    parent: freshParentForFee,
    split: quote.advisory,
    startTurn: turn,
    durationTurns: quote.turns,
    source: "merge",
    scheduleId: transitionId,
    now,
    meta: {
      fromCorpId: fromIdHex,
      toCorpId: toIdHex,
      baseTurns: quote.baseTurns,
      targetTurns: quote.turns,
      speedupFeeAnchor: quote.speedupFeeAnchor,
    },
  });
  if (!feeRes.ok) {
    if (bondsMatured === 0 && buyoutPaidAnchor === 0) await releaseMergeSlot();
    return feeRes;
  }

  await corps.updateOne(
    { _id: parent._id, "pendingGroupTransitions.id": transitionId },
    {
      $set: {
        "pendingGroupTransitions.$.feePaid": true,
        ...(buyoutPaidAnchor > 0
          ? { "pendingGroupTransitions.$.buyoutPaidAnchor": buyoutPaidAnchor }
          : {}),
        updatedAt: now,
      },
    }
  );

  await corps.updateMany(
    { _id: { $in: [fromCorp._id, toCorp._id] } },
    { $set: { "groupRestructuringPenalty.mergeUntilTurn": endsTurn, updatedAt: now } }
  );

  return {
    ok: true,
    transitionId,
    endsTurn,
    ...(bondsMatured > 0 ? { bondPayoffAnchor: bondPayoffPaidAnchor, bondsMatured } : {}),
  };
}

export interface StartGroupSectorTransferInput {
  parent: Corporation;
  fromCorpId: string;
  toCorpId: string;
  sectorIds: string[];
  actor: Actor;
  turn: number;
  now: Date;
}

export async function startGroupSectorTransfer(
  db: Db,
  input: StartGroupSectorTransferInput
): Promise<SubsidiaryCommandResult<{ transitionId: string; endsTurn: number }>> {
  const { parent, actor, turn, now } = input;
  if (!isCeoActor(parent, actor) || !isEligibleAsSubsidiaryParent(parent)) {
    return fail("Only the parent corporation CEO can transfer sectors within the group.", 403);
  }
  if (!ObjectId.isValid(input.fromCorpId) || !ObjectId.isValid(input.toCorpId)) {
    return fail("Invalid corporation id.");
  }
  if (input.fromCorpId === input.toCorpId) {
    return fail("Choose two different companies.");
  }
  const uniqueIds = [...new Set(input.sectorIds)].filter((id) => ObjectId.isValid(id));
  if (uniqueIds.length === 0) return fail("Select at least one sector to move.");

  const corps = corporationsCollection(db);
  const fromId = new ObjectId(input.fromCorpId);
  const toId = new ObjectId(input.toCorpId);
  const fromIsParent = fromId.equals(parent._id);
  const toIsParent = toId.equals(parent._id);

  const [fromCorp, toCorp] = await Promise.all([
    fromIsParent ? Promise.resolve(parent) : corps.findOne({ _id: fromId }),
    toIsParent ? Promise.resolve(parent) : corps.findOne({ _id: toId }),
  ]);
  if (!fromCorp || !toCorp) return fail("One of the selected corporations was not found.", 404);

  for (const sub of [fromIsParent ? null : fromCorp, toIsParent ? null : toCorp]) {
    if (!sub) continue;
    const ctrl = await resolveControllingCorporateParent(db, sub);
    if (!ctrl?.corporationId.equals(parent._id) || !(await whollyOwnedBy(db, sub, parent._id))) {
      return fail(`${sub.name} must be 100% wholly owned by the parent to move sectors.`, 403);
    }
  }

  for (const idHex of [fromCorp._id.toString(), toCorp._id.toString()]) {
    const inMerge = (parent.pendingGroupTransitions ?? []).some(
      (t) => t.kind === "merge" && (t.fromCorpId === idHex || t.toCorpId === idHex)
    );
    if (inMerge) return fail("Cannot move sectors while a merger is in progress.", 409);
  }

  const fromCd = groupCooldownRemaining(
    fromCorp.lastGroupTransferTurn,
    GROUP_TRANSFER_COOLDOWN_TURNS,
    turn
  );
  if (fromCd > 0)
    return fail(`${fromCorp.name} transfer cooldown: ${fromCd} turn(s) remaining.`, 409);
  const toCd = groupCooldownRemaining(
    toCorp.lastGroupTransferTurn,
    GROUP_TRANSFER_COOLDOWN_TURNS,
    turn
  );
  if (toCd > 0) return fail(`${toCorp.name} transfer cooldown: ${toCd} turn(s) remaining.`, 409);

  const alreadyQueued = new Set(
    (parent.pendingGroupTransitions ?? []).flatMap((t) =>
      t.kind === "transfer" ? t.sectorIds : []
    )
  );
  if (uniqueIds.some((id) => alreadyQueued.has(id))) {
    return fail("One or more selected sectors are already in transit.", 409);
  }

  const sectors = await corporateSectorsCollection(db)
    .find({ _id: { $in: uniqueIds.map((id) => new ObjectId(id)) }, corporationId: fromCorp._id })
    .toArray();
  if (sectors.length !== uniqueIds.length) {
    return fail("One or more selected sectors no longer belong to the source corporation.", 409);
  }

  if (fromCorp.bankCharter?.status === "active") {
    const remainingFinancial = await corporateSectorsCollection(db).countDocuments({
      corporationId: fromCorp._id,
      sectorType: "financial",
      _id: { $nin: sectors.map((s) => s._id) },
    });
    if (remainingFinancial === 0) {
      return fail(
        `Cannot remove the last financial sector from an active bank (${fromCorp.name}).`,
        409
      );
    }
  }

  const obligation = await sectorTransferObligationRefusal(
    db,
    fromCorp._id,
    sectors as CorporateSector[]
  );
  if (obligation) return fail(obligation, 409);

  for (const corp of [parent, fromCorp, toCorp]) {
    const barrier = await controllerTransferBarrierError(db, corp, turn, now);
    if (barrier) return fail(barrier, 403);
  }

  const quote = quoteGroupSectorTransfer(sectors.length);
  const transitionId = randomUUID();
  const endsTurn = turn + quote.turns;
  const fromIdHex = fromCorp._id.toString();
  const toIdHex = toCorp._id.toString();
  const transition = {
    id: transitionId,
    kind: "transfer" as const,
    fromCorpId: fromIdHex,
    toCorpId: toIdHex,
    fromName: fromCorp.name,
    toName: toCorp.name,
    sectorIds: uniqueIds,
    startedTurn: turn,
    endsTurn,
    totalTurns: quote.turns,
    marginPenaltyPts: quote.marginPenaltyPts,
    upfrontFeeAnchor: quote.feeAnchor,
    advisoryPerTurnAnchor: quote.advisory.advisoryPerTurnAnchor,
  };

  const feeRes = await chargeRestructuringFee(db, {
    parent,
    split: quote.advisory,
    startTurn: turn,
    durationTurns: quote.turns,
    source: "transfer",
    scheduleId: transitionId,
    now,
    meta: {
      fromCorpId: fromIdHex,
      toCorpId: toIdHex,
      sectorCount: sectors.length,
    },
    guardedTransition: {
      transition,
      involvedCorpIds: [fromIdHex, toIdHex],
    },
  });
  if (!feeRes.ok) return feeRes;

  await corps.updateMany(
    { _id: { $in: [fromCorp._id, toCorp._id] } },
    { $set: { "groupRestructuringPenalty.transferUntilTurn": endsTurn, updatedAt: now } }
  );

  return { ok: true, transitionId, endsTurn };
}

export interface ChangeSubsidiaryFocusInput {
  parent: Corporation;
  targetCorpId: string;
  primaryType: OperatingSectorType;
  secondaryType: OperatingSectorType | null;
  actor: Actor;
  turn: number;
  now: Date;
}

export async function changeSubsidiaryFocus(
  db: Db,
  input: ChangeSubsidiaryFocusInput
): Promise<SubsidiaryCommandResult<{ cooldownUntilTurn: number }>> {
  const { parent, actor, turn, now } = input;
  if (!isCeoActor(parent, actor) || !isEligibleAsSubsidiaryParent(parent)) {
    return fail("Only the parent corporation CEO can change a subsidiary's specialization.", 403);
  }
  if (!ObjectId.isValid(input.targetCorpId)) return fail("Invalid corporation id.");

  const corps = corporationsCollection(db);
  const targetId = new ObjectId(input.targetCorpId);
  const isParentTarget = targetId.equals(parent._id);
  const target = isParentTarget ? parent : await corps.findOne({ _id: targetId });
  if (!target) return fail("Corporation not found.", 404);

  if (!isParentTarget) {
    const ctrl = await resolveControllingCorporateParent(db, target);
    if (!ctrl?.corporationId.equals(parent._id) || !(await whollyOwnedBy(db, target, parent._id))) {
      return fail(`${target.name} must be 100% wholly owned to change its specialization.`, 403);
    }
  }

  if (input.secondaryType !== null && input.secondaryType === input.primaryType) {
    return fail("Primary and secondary focus must be different.");
  }

  const cooldownUntil = target.typeSwitchCooldownUntilTurn ?? 0;
  if (turn < cooldownUntil) {
    return fail(
      `Specialization switch on cooldown (${cooldownUntil - turn} turn(s) remaining).`,
      409
    );
  }

  const quote = quoteSubsidiaryFocusChange({
    currentPrimary: target.type,
    currentSecondary: target.secondaryType ?? null,
    nextPrimary: input.primaryType,
    nextSecondary: input.secondaryType,
  });
  if (!quote.primaryChanged && !quote.secondaryChanged) {
    return fail("Choose a different primary or secondary specialization.");
  }

  const scheduleId = randomUUID();
  const feeRes = await chargeRestructuringFee(db, {
    parent,
    split: quote.advisory,
    startTurn: turn,
    durationTurns: quote.penaltyTurns,
    source: "focus",
    scheduleId,
    now,
    meta: { targetCorpId: target._id.toString(), primaryType: input.primaryType },
  });
  if (!feeRes.ok) return feeRes;

  const updates: Record<string, unknown> = {
    type: input.primaryType,
    secondaryType: input.secondaryType,
    typeSwitchTurn: turn,
    typeSwitchCooldownUntilTurn: turn + quote.cooldownTurns,
    updatedAt: now,
  };
  let techUnset: Record<string, ""> | undefined;
  let techInc: Record<string, number> | undefined;

  if (quote.primaryChanged) {
    const gs = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { startingYear: 1, currentYear: 1 } }
    );
    const startingYear = gs?.startingYear ?? STARTING_YEAR;
    const currentYear = gs?.currentYear ?? startingYear + Math.floor((turn - 1) / TURNS_PER_YEAR);
    const migration = migrateUnlockedTechOnPrimaryTypeSwitch(
      target.unlockedTechNodeIds,
      target.type,
      input.primaryType,
      currentYear,
      target.techDecadeLane
    );
    updates.unlockedTechNodeIds = migration.unlockedTechNodeIds;
    if (migration.clearDecadeLaneIds.length > 0) {
      techUnset = {};
      for (const decadeId of migration.clearDecadeLaneIds) {
        techUnset[`techDecadeLane.${decadeId}`] = "";
        techUnset[`techDecadeChosenTurn.${decadeId}`] = "";
      }
    }
    const mkt = Math.min(
      migration.strengthGrantReversal.marketingStrength,
      target.marketingStrength ?? 0
    );
    const logi = Math.min(
      migration.strengthGrantReversal.logisticsStrength,
      target.logisticsStrength ?? 0
    );
    if (mkt > 0 || logi > 0) {
      techInc = {};
      if (mkt > 0) techInc.marketingStrength = -mkt;
      if (logi > 0) techInc.logisticsStrength = -logi;
    }
  }

  const updateDoc: Record<string, unknown> = { $set: updates };
  if (techUnset) updateDoc.$unset = techUnset;
  if (techInc) updateDoc.$inc = techInc;
  const focusWrite = await corps.updateOne(
    {
      _id: target._id,
      $or: [
        { typeSwitchCooldownUntilTurn: { $exists: false } },
        { typeSwitchCooldownUntilTurn: { $lte: turn } },
      ],
    },
    updateDoc
  );
  if (focusWrite.matchedCount !== 1) {
    return fail("Specialization switch on cooldown.", 409);
  }

  return { ok: true, cooldownUntilTurn: turn + quote.cooldownTurns };
}
