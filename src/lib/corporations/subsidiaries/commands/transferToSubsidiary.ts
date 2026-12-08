import { afterCommit } from "@/lib/db/sessionDb";
import { createNotification } from "@/lib/notifications";
import { ObjectId, type Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { isNppAutoResolvableTarget } from "@/lib/corporations/commands/acquisitions/rules";
import { controllerTransferBarrierError } from "@/lib/corporations/commands/acquisitions/controllerTransferBarrier";
import { resolveControllingCorporateParent } from "@/lib/corporations/reservedCorporateHoldings";
import {
  prepareConstructionBorrowerTransfers,
  settleConstructionBorrowerTransfers,
} from "@/lib/banking/constructionBorrowerTransfer";
import {
  releaseConstructionPropertyTransition,
  reserveSectorsForTransition,
} from "@/lib/corporations/securedConstructionProperty";
import {
  getCorpFxRate,
  anchorToCorpLiquidCapital,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { atomicallyDebitCorpLiquidCapital } from "@/lib/financialTxLog/atomicCashGuard";
import { creditTreasuryProceedsPaired } from "@/lib/nationalization/treasury";
import { emitTx } from "@/lib/financialTxLog/emit";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { isEligibleAsSubsidiaryParent } from "../helpers";
import { spinOffCooldownTurnsRemaining, spinOffCostAnchor } from "../constants";
import { selectTransferSectors, whollyOwnedBy } from "../sectorTransferSelection";
import { sectorTransferObligationRefusal } from "../sectorTransferObligations";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";

type Offer = NonNullable<Corporation["subsidiarySectorTransfer"]>;
type Actor = { userId: string; activeCharacterId?: string | null };
export type TransferSelection = {
  sectorType: OperatingSectorType;
  sectorTypes?: OperatingSectorType[];
  sectorIds?: string[];
};

async function validatePair(
  db: Db,
  parent: Corporation,
  target: Corporation,
  actor: Actor,
  turn: number,
  now: Date
): Promise<string | null> {
  if (!isCeoActor(parent, actor) || !isEligibleAsSubsidiaryParent(parent))
    return "Only the current parent CEO can transfer sites.";
  if (
    target._id.equals(parent._id) ||
    target.subsidiaryFormalizedAtTurn == null ||
    target.countryOwnerId
  )
    return "Choose a formalized subsidiary.";
  const controlling = await resolveControllingCorporateParent(db, target);
  if (
    !controlling?.corporationId.equals(parent._id) ||
    !(await whollyOwnedBy(db, target, parent._id))
  )
    return "The parent must own all of the subsidiary's shares, including reserved shares.";
  const cooldown = spinOffCooldownTurnsRemaining(parent.lastSpinOffTurn, turn);
  if (cooldown > 0) return `Spin-off is on cooldown for ${cooldown} more turn(s).`;
  for (const corp of [parent, target]) {
    const restriction = await controllerTransferBarrierError(db, corp, turn, now);
    if (restriction) return restriction;
  }
  return null;
}

async function snapshotSites(
  db: Db,
  sites: readonly CorporateSector[]
): Promise<Offer["sites"] | null> {
  const ids = sites.flatMap((site) =>
    site.constructionFinancing?.loanFunded && ObjectId.isValid(site.constructionFinancing.loanId)
      ? [new ObjectId(site.constructionFinancing.loanId)]
      : []
  );
  const loans = ids.length
    ? await bankLoansCollection(db)
        .find({ _id: { $in: ids } })
        .toArray()
    : [];
  const byId = new Map(loans.map((loan) => [loan._id.toString(), loan]));
  const rows: Offer["sites"] = [];
  for (const site of sites) {
    const claim = site.constructionFinancing;
    const loan = claim?.loanFunded ? byId.get(claim.loanId) : undefined;
    if (claim?.loanFunded && (!loan || !Number.isFinite(loan.outstanding))) return null;
    rows.push({
      id: site._id,
      name: `${site.displayName?.trim() || site.sectorType} (${site.stateId}, ${site.countryId})`,
      sectorType: site.sectorType,
      stateId: site.stateId,
      countryId: site.countryId,
      ...(claim ? { claimId: claim.claimId } : {}),
      ...(loan
        ? {
            loanId: loan._id.toString(),
            loanOutstanding: loan.outstanding,
            loanCurrency: loan.currency,
          }
        : {}),
    });
  }
  return rows.sort((a, b) => a.id.toString().localeCompare(b.id.toString()));
}
async function snapshotMatches(
  db: Db,
  current: Offer["sites"],
  agreed: Offer["sites"],
  parentId: ObjectId
): Promise<boolean> {
  if (current.length !== agreed.length) return false;
  for (let i = 0; i < agreed.length; i++) {
    const before = agreed[i],
      now = current[i];
    if (
      !before.id.equals(now.id) ||
      before.sectorType !== now.sectorType ||
      before.stateId !== now.stateId ||
      before.countryId !== now.countryId
    )
      return false;
    if (before.loanId && !now.loanId && !now.claimId) {
      const closed = await bankLoansCollection(db).findOne({ _id: new ObjectId(before.loanId) });
      if (
        !closed ||
        closed.status !== "repaid" ||
        closed.outstanding !== 0 ||
        !closed.borrowerId?.equals(parentId) ||
        !closed.constructionCollateral?.sectorId.equals(before.id) ||
        closed.constructionCollateral.claimId !== before.claimId ||
        closed.currency !== before.loanCurrency
      )
        return false;
      continue;
    }
    if (
      before.claimId !== now.claimId ||
      before.loanId !== now.loanId ||
      before.loanCurrency !== now.loanCurrency
    )
      return false;
    if (
      before.loanId &&
      (before.loanOutstanding == null ||
        now.loanOutstanding == null ||
        now.loanOutstanding < 0 ||
        now.loanOutstanding > before.loanOutstanding)
    )
      return false;
  }
  return true;
}

async function executeTransfer(
  db: Db,
  parent: Corporation,
  target: Corporation,
  sites: CorporateSector[],
  turn: number,
  now: Date,
  transferId: ObjectId,
  agreedSites?: Offer["sites"]
): Promise<SubsidiaryCommandResult<{ corporationId: string }>> {
  const obligation = await sectorTransferObligationRefusal(db, parent._id, sites);
  if (obligation) return fail(obligation, 409);
  const collisions = await corporateSectorsCollection(db)
    .find(
      {
        corporationId: target._id,
        $or: sites.map((site) => ({ stateId: site.stateId, sectorType: site.sectorType })),
      },
      { projection: { _id: 1 } }
    )
    .toArray();
  if (collisions.length)
    return fail(
      "The subsidiary already has an operation of the same type in a selected location. Move or resolve that operation first.",
      409
    );
  // Force a write conflict with concurrent changes to the receiving company.
  const locked = await corporationsCollection(db).updateOne(
    { _id: target._id },
    { $set: { updatedAt: now } }
  );
  if (!locked.matchedCount) return fail("The subsidiary changed. Try again.", 409);
  const key = `subsidiary-transfer:${transferId.toHexString()}`;
  const prepared = await prepareConstructionBorrowerTransfers(db, {
    sectors: sites,
    toId: target._id,
    toCurrency: resolveCorpLiquidCurrencyCode(target) ?? undefined,
    operationKey: key,
    turn,
  });
  if (!prepared.ok) return fail(prepared.error, 409);
  if (
    agreedSites &&
    prepared.plan.transfers.some((loan) => {
      const agreed = agreedSites.find((site) => site.id.equals(loan.sectorId));
      return (
        !agreed ||
        agreed.loanId !== loan.loanId.toString() ||
        agreed.claimId !== loan.claimId ||
        agreed.loanCurrency !== loan.currency ||
        agreed.loanOutstanding == null ||
        loan.outstandingLocal > agreed.loanOutstanding
      );
    })
  )
    return fail("A construction loan changed; request a new offer.", 409);
  const markers = await reserveSectorsForTransition(
    db,
    sites,
    "subsidiary_transfer",
    key,
    false,
    prepared.plan
  );
  if (!markers) return fail("A site is changing ownership or financing. Try again.", 409);
  const rate = await getCorpFxRate(db, parent);
  const costLocal = Math.round(
    anchorToCorpLiquidCapital(spinOffCostAnchor(sites.length), parent, rate)
  );
  if (!Number.isSafeInteger(costLocal) || costLocal <= 0)
    return fail("The transfer cost is unavailable.", 409);
  const debit = await atomicallyDebitCorpLiquidCapital(db, parent._id, costLocal);
  if (!debit.ok) return fail("The parent lacks funds for the transfer fee.");
  for (const [index, site] of sites.entries()) {
    const moved = await corporateSectorsCollection(db).updateOne(
      {
        _id: site._id,
        corporationId: parent._id,
        "constructionPropertyTransition.key": markers[index],
        ...prepared.plan.claimFilterFor(site),
      },
      { $set: { corporationId: target._id, ...prepared.plan.setFor(site._id), updatedAt: now } }
    );
    if (moved.matchedCount !== 1) throw new Error("A selected site changed during transfer");
  }
  await settleConstructionBorrowerTransfers(db, prepared.plan);
  await Promise.all(
    sites.map((site, index) => releaseConstructionPropertyTransition(db, site._id, markers[index]))
  );
  await corporationsCollection(db).updateOne(
    { _id: parent._id },
    { $set: { lastSpinOffTurn: turn, updatedAt: now } }
  );
  const feeToTreasury = await creditTreasuryProceedsPaired(db, {
    countryId: parent.countryId,
    amountLocal: costLocal,
    now,
    flow: "incorporation_fee",
    key: `${key}:fee`,
    site: "subsidiary.transferFee",
  });
  await emitTx(db, {
    type: "corp_capital_seed",
    turn,
    createdAt: now,
    subjectType: "corporation",
    subjectId: parent._id,
    subjectName: parent.name,
    amount: -costLocal,
    balanceAfter: debit.newBalance,
    currencyCode: resolveCorpLiquidCurrencyCode(parent) ?? "USD",
    counterpartyType: "government",
    counterpartyName: `${parent.countryId} treasury`,
    meta: {
      kind: "subsidiary_transfer",
      targetCorporationId: target._id.toString(),
      transferredSectors: sites.length,
    },
  });
  if (feeToTreasury > 0)
    await emitTx(db, {
      type: "gov_tax_revenue",
      turn,
      createdAt: now,
      subjectType: "government",
      countryId: parent.countryId,
      subjectName: `${parent.countryId} treasury`,
      amount: feeToTreasury,
      currencyCode: resolveCorpLiquidCurrencyCode(parent) ?? "USD",
      counterpartyType: "corporation",
      counterpartyId: parent._id,
      counterpartyName: parent.name,
      meta: { kind: "subsidiary_transfer", side: "incorporation_fee" },
    });
  return { ok: true, corporationId: target._id.toString() };
}

export async function proposeSubsidiarySectorTransfer(
  db: Db,
  input: {
    parent: Corporation;
    targetId: ObjectId;
    actor: Actor;
    selection: TransferSelection;
    turn: number;
    now: Date;
  }
): Promise<SubsidiaryCommandResult<{ corporationId: string; pending: boolean }>> {
  const target = await corporationsCollection(db).findOne({ _id: input.targetId });
  if (!target) return fail("Subsidiary not found.", 404);
  const refusal = await validatePair(db, input.parent, target, input.actor, input.turn, input.now);
  if (refusal) return fail(refusal, 403);
  const selected = await selectTransferSectors(db, {
    parentId: input.parent._id,
    ...input.selection,
  });
  if (!selected.ok) return selected;
  const obligation = await sectorTransferObligationRefusal(db, input.parent._id, selected.sectors);
  if (obligation) return fail(obligation, 409);
  if (isNppAutoResolvableTarget(target) && target.ceoVacant !== true) {
    const result = await executeTransfer(
      db,
      input.parent,
      target,
      selected.sectors,
      input.turn,
      input.now,
      new ObjectId()
    );
    return result.ok ? { ...result, pending: false } : result;
  }
  if (
    target.ceoVacant ||
    target.caretakerCeo ||
    !target.userId ||
    !target.ceoId ||
    target.ceoType !== "character"
  )
    return fail("The subsidiary needs a current player CEO to accept this transfer.", 409);
  const sites = await snapshotSites(db, selected.sectors);
  if (!sites) return fail("A selected construction loan is unavailable. Try again.", 409);
  const offer: Offer = {
    id: new ObjectId(),
    parentId: input.parent._id,
    parentUserId: new ObjectId(input.actor.userId),
    parentCharacterId: input.actor.activeCharacterId,
    recipientUserId: target.userId,
    recipientCeoId: target.ceoId,
    recipientCeoHistoryLength: target.ceoHistory?.length ?? 0,
    parentCeoHistoryLength: input.parent.ceoHistory?.length ?? 0,
    sectorType: input.selection.sectorType,
    sectorTypes: input.selection.sectorTypes ?? [input.selection.sectorType],
    sites,
    createdTurn: input.turn,
    expiresTurn: input.turn + 24,
  };
  const saved = await corporationsCollection(db).updateOne(
    {
      _id: target._id,
      $or: [
        { subsidiarySectorTransfer: null },
        { "subsidiarySectorTransfer.parentId": input.parent._id },
        { "subsidiarySectorTransfer.expiresTurn": { $lte: input.turn } },
      ],
    },
    { $set: { subsidiarySectorTransfer: offer } }
  );
  if (saved.matchedCount !== 1)
    return fail("The subsidiary already has a pending site transfer.", 409);
  await afterCommit(db, () =>
    createNotification({
      userId: target.userId,
      type: "corp_vote_opened",
      title: "Subsidiary site transfer proposed",
      message: `${input.parent.name} proposed transferring ${sites.length} site(s) to ${target.name}. Review the sites and any loans in the Structure tab.`,
      metadata: { corporationId: target._id.toString() },
    })
  );
  return { ok: true, corporationId: target._id.toString(), pending: true };
}

export async function respondSubsidiarySectorTransfer(
  db: Db,
  input: {
    target: Corporation;
    actor: Actor;
    offerId: ObjectId;
    accept: boolean;
    turn: number;
    now: Date;
  }
): Promise<SubsidiaryCommandResult<{ corporationId: string }>> {
  if (
    !isCeoActor(input.target, input.actor) ||
    !input.actor.activeCharacterId ||
    input.target.ceoId?.toString() !== input.actor.activeCharacterId
  )
    return fail("Only the subsidiary's CEO can respond.", 403);
  if (input.accept && input.target.lastSubsidiarySectorTransferId?.equals(input.offerId))
    return { ok: true, corporationId: input.target._id.toString() };
  const offer = input.target.subsidiarySectorTransfer;
  if (!offer?.id.equals(input.offerId))
    return fail("This transfer offer is no longer available.", 409);
  if (!input.accept) {
    const closed = await corporationsCollection(db).updateOne(
      { _id: input.target._id, "subsidiarySectorTransfer.id": offer.id },
      { $set: { subsidiarySectorTransfer: null } }
    );
    if (!closed.matchedCount) return fail("The offer changed.", 409);
    return { ok: true, corporationId: input.target._id.toString() };
  }
  if (
    input.turn >= offer.expiresTurn ||
    input.target.ceoType !== "character" ||
    !!input.target.caretakerCeo ||
    !input.target.ceoId?.equals(offer.recipientCeoId) ||
    !input.target.userId?.equals(offer.recipientUserId) ||
    (input.target.ceoHistory?.length ?? 0) !== offer.recipientCeoHistoryLength
  )
    return fail("The offer expired or the receiving CEO changed; request a new offer.", 409);
  const parent = await corporationsCollection(db).findOne({ _id: offer.parentId });
  if (!parent) return fail("Parent corporation not found.", 404);
  if ((parent.ceoHistory?.length ?? 0) !== offer.parentCeoHistoryLength)
    return fail("The parent CEO changed; request a new offer.", 409);
  const refusal = await validatePair(
    db,
    parent,
    input.target,
    { userId: offer.parentUserId.toString(), activeCharacterId: offer.parentCharacterId },
    input.turn,
    input.now
  );
  if (refusal) return fail(refusal, 409);
  const selected = await selectTransferSectors(db, {
    parentId: parent._id,
    sectorType: offer.sectorType,
    sectorTypes: offer.sectorTypes,
    sectorIds: offer.sites.map((site) => site.id.toString()),
  });
  if (!selected.ok) return selected;
  const current = await snapshotSites(db, selected.sectors);
  if (!current || !(await snapshotMatches(db, current, offer.sites, parent._id)))
    return fail("The selected sites or their loans changed; request a new offer.", 409);
  const result = await executeTransfer(
    db,
    parent,
    input.target,
    selected.sectors,
    input.turn,
    input.now,
    offer.id,
    offer.sites
  );
  if (!result.ok) return result;
  const done = await corporationsCollection(db).updateOne(
    { _id: input.target._id, "subsidiarySectorTransfer.id": offer.id },
    { $set: { subsidiarySectorTransfer: null, lastSubsidiarySectorTransferId: offer.id } }
  );
  if (!done.matchedCount) throw new Error("The subsidiary offer changed during transfer");
  return result;
}
