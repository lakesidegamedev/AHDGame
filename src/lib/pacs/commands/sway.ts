import { ObjectId, type ClientSession, type Db } from "mongodb";
import { badRequest, conflict, forbidden, notFound } from "@/lib/api/errors";
import type { Character } from "@/lib/db/types/character";
import type { Bill, BillStatus } from "@/lib/db/types/legislation";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type {
  BillSwayOffer,
  BillSwayOfferDirection,
  BillSwayOfferMode,
  SwayBallotField,
} from "@/lib/db/types/politicalGroup";
import { resolveBillVoteField, type BillVoteField } from "@/lib/congress/billVoteField";
import {
  billSwayOffersCollection,
  politicalGroupLedgerCollection,
  politicalGroupRelationshipsCollection,
  politicalGroupsCollection,
} from "@/lib/db/repositories/politicalGroups";
import { billsCollection } from "@/lib/db/repositories/bills";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { getGameStateCore } from "@/lib/gameState";
import { getGameTime } from "@/lib/time/gameTime";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import {
  resolveNppBillCountryId,
  resolveNppBillVoterOffices,
} from "@/lib/turn/npp/rules/billVoterOffices";
import { runWithOptionalTransaction } from "@/lib/db/runWithOptionalTransaction";
import { afterCommit } from "@/lib/db/sessionDb";
import { createSystemNewsPost } from "@/lib/news";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { emitTxBulk, loadTxThresholds } from "@/lib/financialTxLog/emit";
import {
  campaignFundsField,
  findPoliticalGroup,
  isPoliticalGroupHead,
  loadCountryLawLevers,
} from "../access";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";
import { makePacContributionTx } from "../financialTx";
import { makePoliticalLedgerEntry } from "../ledger";
import { loadPacPriceContext, pacLocalPerAnchor } from "../pricing";
import { anchorToLocalAmount, localToAnchorAmount, pacRulesForCountry } from "../rules/config";
import { AUDIT_FINE_MAX_ANCHOR, evaluateAuditScandal } from "../rules/auditScandal";
import { canSpendActionBudget } from "../rules/spending";
import { isRestrictedAtTurn, scrutinyAppearanceAfterAction } from "../rules/scrutiny";
import {
  isBillOpenForSway,
  isSwayBallotClosed,
  relationshipBlocksOffer,
  swayForceForOffer,
} from "../rules/sway";

type OfferVoteTarget = Pick<BillSwayOffer, "targetKind" | "targetId"> & {
  ballotField?: SwayBallotField;
};

function billBallotVotes(bill: Bill, field: BillVoteField) {
  if (field === "otherChamberVotes") return bill.otherChamberVotes;
  if (field === "vetoOverrideVotes") return bill.vetoOverrideVotes;
  return bill.votes;
}

function getBillVoteMap(
  bill: Bill,
  offer: OfferVoteTarget
): {
  vote: "for" | "against" | "abstain" | null;
  exists: boolean;
  ballotField: BillVoteField;
} {
  const ballotField = offer.ballotField ?? resolveBillVoteField(bill);
  const key =
    offer.targetKind === "npp"
      ? `npp_${offer.targetId.toHexString()}`
      : offer.targetId.toHexString();
  const value = billBallotVotes(bill, ballotField)?.[key];
  if (value === "for" || value === "against" || value === "abstain") {
    return { vote: value, exists: true, ballotField };
  }
  return { vote: null, exists: false, ballotField };
}

export function billSwayVoteForTarget(
  bill: Bill,
  offer: OfferVoteTarget
): "for" | "against" | "abstain" | null {
  return getBillVoteMap(bill, offer).vote;
}

export function billSwayTargetHasVoted(bill: Bill, offer: OfferVoteTarget): boolean {
  return getBillVoteMap(bill, offer).exists;
}

export function billSwayBallotClosed(
  bill: Bill,
  ballotField: SwayBallotField | undefined,
  currentTurn: number,
  now: Date
): boolean {
  return isSwayBallotClosed({
    status: bill.status,
    ballotField: ballotField ?? resolveBillVoteField(bill),
    votingEndsAt: bill.votingEndsAt,
    votingEndsOnTurn: bill.votingEndsOnTurn,
    otherChamberVotingEndsAt: bill.otherChamberVotingEndsAt,
    otherChamberVotingEndsOnTurn: bill.otherChamberVotingEndsOnTurn,
    overrideVotingEndsAt: bill.overrideVotingEndsAt,
    overrideVotingEndsOnTurn: bill.overrideVotingEndsOnTurn,
    currentTurn,
    now,
  });
}

export function billIsClosedForSway(bill: Pick<Bill, "status">): boolean {
  return !isBillOpenForSway(bill.status);
}

const LEGACY_DEFAULT_COUNTRY_ID: CountryId = "US";

function countryScopeFilter(countryId: string): Record<string, unknown> {
  if (countryId === LEGACY_DEFAULT_COUNTRY_ID) {
    // Legacy national US rows may omit countryId.
    return {
      $or: [{ countryId: LEGACY_DEFAULT_COUNTRY_ID }, { countryId: { $exists: false } }],
    };
  }
  return { countryId: countryId as CountryId };
}

export async function resolveBillSwayTargets(db: Db, bill: Bill) {
  const countryId = resolveNppBillCountryId(bill);
  const state = await getGameStateCore(db);
  const layout = await loadRuntimeCountryOffices(db, countryId, state?.preset);
  const { officeTypes, lowerOfficeType } = resolveNppBillVoterOffices(bill, state?.preset, layout);
  if (officeTypes.length === 0) return [];
  const officials = await electedOfficialsCollection(db)
    .find(
      { ...countryScopeFilter(countryId), officeType: { $in: officeTypes } },
      {
        projection: {
          characterId: 1,
          characterName: 1,
          nppId: 1,
          isNPP: 1,
          party: 1,
          officeType: 1,
          seatsHeld: 1,
        },
      }
    )
    .toArray();
  const charIds = officials
    .filter((row) => !row.isNPP && row.characterId)
    .map((row) => row.characterId!)
    .filter(Boolean);
  const nppIds = officials
    .filter((row) => row.isNPP && row.nppId)
    .map((row) => row.nppId!)
    .filter(Boolean);
  const [characters, npps] = await Promise.all([
    charIds.length
      ? charactersCollection(db)
          .find({ _id: { $in: charIds } }, { projection: { _id: 1, name: 1 } })
          .toArray()
      : [],
    nppIds.length
      ? nppsCollection(db)
          .find({ _id: { $in: nppIds } }, { projection: { _id: 1, name: 1, party: 1 } })
          .toArray()
      : [],
  ]);
  const charByName = new Map(characters.map((row) => [row._id.toString(), row.name]));
  const nppById = new Map(npps.map((row) => [row._id.toString(), row]));
  const seen = new Set<string>();
  const targets: Array<{
    kind: "character" | "npp";
    id: string;
    name: string;
    party: string | null;
    officeType: string;
    seatsHeld: number;
    hasVoted: boolean;
    ballotField: BillVoteField;
  }> = [];
  for (const row of officials) {
    const kind = row.isNPP ? ("npp" as const) : ("character" as const);
    const targetId = kind === "npp" ? row.nppId : row.characterId;
    if (!targetId) continue;
    const key = kind === "npp" ? `npp_${targetId.toHexString()}` : targetId.toHexString();
    if (seen.has(key)) continue;
    seen.add(key);
    const npp = kind === "npp" ? nppById.get(targetId.toString()) : null;
    const name =
      kind === "npp"
        ? (npp?.name ?? "NPP legislator")
        : (row.characterName ?? charByName.get(targetId.toString()) ?? "Legislator");
    const ballotField = resolveBillVoteField(bill, {
      voterOfficeType: row.officeType,
      lowerOfficeType,
    });
    targets.push({
      kind,
      id: targetId.toString(),
      name,
      party: row.party ?? npp?.party ?? null,
      officeType: row.officeType,
      seatsHeld: row.seatsHeld ?? 1,
      hasVoted: Boolean(billBallotVotes(bill, ballotField)?.[key]),
      ballotField,
    });
  }
  return targets;
}

export async function listOpenBillsForCountry(db: Db, countryId: string) {
  const statuses: BillStatus[] = [
    "proposed",
    "active",
    "active_both",
    "active_other",
    "veto_override",
    "override_shugiin",
    "cabinet_review",
  ];
  const now = new Date();
  const [state, bills] = await Promise.all([
    getGameStateCore(db),
    billsCollection(db)
      .find(
        { ...countryScopeFilter(countryId), status: { $in: statuses } },
        {
          projection: {
            _id: 1,
            title: 1,
            status: 1,
            category: 1,
            countryId: 1,
            stateId: 1,
            currentChamber: 1,
            votingEndsAt: 1,
            votingEndsOnTurn: 1,
            otherChamberVotingEndsAt: 1,
            otherChamberVotingEndsOnTurn: 1,
            overrideVotingEndsAt: 1,
            overrideVotingEndsOnTurn: 1,
            updatedAt: 1,
          },
        }
      )
      .sort({ updatedAt: -1 })
      .limit(100)
      .toArray(),
  ]);
  const currentTurn = state?.currentTurn ?? 0;
  const layout = await loadRuntimeCountryOffices(db, countryId as CountryId, state?.preset);
  return bills
    .filter((bill) => {
      if (resolveNppBillCountryId(bill) !== countryId) return false;
      if (billSwayBallotClosed(bill, undefined, currentTurn, now)) return false;
      const { officeTypes } = resolveNppBillVoterOffices(bill, state?.preset, layout);
      return officeTypes.length > 0;
    })
    .slice(0, 60)
    .map((bill) => ({
      billId: bill._id.toString(),
      title: bill.title,
      status: bill.status,
      category: bill.category ?? null,
      currentChamber: bill.currentChamber ?? null,
      votingEndsOnTurn:
        bill.overrideVotingEndsOnTurn ??
        bill.otherChamberVotingEndsOnTurn ??
        bill.votingEndsOnTurn ??
        null,
    }));
}

export async function listGroupSwayOffers(db: Db, groupId: ObjectId) {
  const offers = await billSwayOffersCollection(db)
    .find({ groupId })
    .sort({ createdAt: -1 })
    .limit(40)
    .toArray();
  if (offers.length === 0) return [];
  const billIds = [...new Set(offers.map((offer) => offer.billId.toHexString()))].map(
    (id) => new ObjectId(id)
  );
  const bills = await billsCollection(db)
    .find({ _id: { $in: billIds } }, { projection: { _id: 1, title: 1, status: 1 } })
    .toArray();
  const billById = new Map(bills.map((bill) => [bill._id.toString(), bill]));
  return offers.map((offer) => {
    const bill = billById.get(offer.billId.toString());
    return {
      offerId: offer._id.toString(),
      billId: offer.billId.toString(),
      billTitle: bill?.title ?? "Bill",
      billStatus: bill?.status ?? null,
      targetKind: offer.targetKind,
      targetId: offer.targetId.toString(),
      targetName: offer.targetName,
      direction: offer.direction,
      mode: offer.mode,
      amount: offer.amount,
      status: offer.status,
      createdTurn: offer.createdTurn,
      acceptedTurn: offer.acceptedTurn ?? null,
      resolvedTurn: offer.resolvedTurn ?? null,
      resolutionNote: offer.resolutionNote ?? null,
    };
  });
}

export async function getSwayOptionsForGroup(
  db: Db,
  character: Character,
  groupId: ObjectId,
  billId: string
) {
  const group = await findPoliticalGroup(db, groupId);
  if (!isPoliticalGroupHead(group, character._id)) {
    throw forbidden("Only the lobby head can offer campaign funds to sway a bill.");
  }
  if (!ObjectId.isValid(billId)) throw badRequest("Invalid bill id.");
  const bill = await billsCollection(db).findOne({ _id: new ObjectId(billId) });
  if (!bill) throw notFound("Bill not found");
  const countryId = resolveNppBillCountryId(bill);
  if (countryId !== group.countryId) throw forbidden("That bill is outside this group's country.");
  if (!isBillOpenForSway(bill.status)) throw conflict("This bill is no longer open for lobbying.");
  const targets = await resolveBillSwayTargets(db, bill);
  return {
    bill: {
      id: bill._id.toString(),
      title: bill.title,
      status: bill.status,
      currentChamber: bill.currentChamber,
    },
    targets,
  };
}

export interface CreateSwayOfferInput {
  billId: string;
  targetKind: "character" | "npp";
  targetId: string;
  direction: BillSwayOfferDirection;
  mode: BillSwayOfferMode;
  amount: number;
  idempotencyKey?: string;
}

async function loadRelationshipScore(
  db: Db,
  groupId: ObjectId,
  targetKind: "character" | "npp",
  targetId: ObjectId,
  defaultScore: number,
  session?: ClientSession
): Promise<number> {
  const relationship = await politicalGroupRelationshipsCollection(db).findOne(
    { groupId, targetKind, targetId },
    { session }
  );
  return relationship?.score ?? defaultScore;
}

async function creditCharacterCampaignFunds(
  db: Db,
  characterId: ObjectId,
  amount: number,
  forex: boolean,
  session?: ClientSession
) {
  const field = campaignFundsField(forex);
  const result = await charactersCollection(db).updateOne(
    { _id: characterId },
    { $inc: { [field]: amount }, $set: { updatedAt: new Date() } },
    session ? { session } : undefined
  );
  if (result.matchedCount === 0) throw notFound("Legislator character not found");
}

async function creditNppCampaignFunds(
  db: Db,
  nppId: ObjectId,
  amount: number,
  session?: ClientSession
) {
  const result = await nppsCollection(db).updateOne(
    { _id: nppId },
    { $inc: { funds: amount }, $set: { updatedAt: new Date() } },
    session ? { session } : undefined
  );
  if (result.matchedCount === 0) throw notFound("Legislator NPP not found");
}

async function creditSwayTarget(
  db: Db,
  offer: Pick<BillSwayOffer, "targetKind" | "targetId">,
  amount: number,
  forex: boolean,
  session?: ClientSession
) {
  if (offer.targetKind === "character") {
    await creditCharacterCampaignFunds(db, offer.targetId, amount, forex, session);
  } else {
    await creditNppCampaignFunds(db, offer.targetId, amount, session);
  }
}

export async function createSwayOffer(
  db: Db,
  character: Character,
  groupId: ObjectId,
  input: CreateSwayOfferInput
): Promise<{ offer: BillSwayOffer; duplicate: boolean }> {
  const now = new Date();
  const [time, group] = await Promise.all([getGameTime(), findPoliticalGroup(db, groupId)]);
  if (!pacRulesForCountry(group.countryId).enabled) {
    throw forbidden("Political groups are not enabled in this country.");
  }
  if (!isPoliticalGroupHead(group, character._id)) {
    throw forbidden("Only the lobby head can offer campaign funds to sway a bill.");
  }
  const scopedIdempotencyKey = input.idempotencyKey
    ? `${group._id.toHexString()}:${character._id.toHexString()}:${input.idempotencyKey}`
    : undefined;
  if (scopedIdempotencyKey) {
    const existing = await billSwayOffersCollection(db).findOne({
      idempotencyKey: scopedIdempotencyKey,
    });
    if (existing) return { offer: existing, duplicate: true };
  }
  if (!ObjectId.isValid(input.billId)) throw badRequest("Invalid bill id.");
  const bill = await billsCollection(db).findOne({ _id: new ObjectId(input.billId) });
  if (!bill) throw notFound("Bill not found");
  const billCountry = resolveNppBillCountryId(bill);
  if (billCountry !== group.countryId)
    throw forbidden("That bill is outside this group's country.");
  if (!isBillOpenForSway(bill.status)) throw conflict("This bill is no longer open for lobbying.");
  if (input.targetKind !== "character" && input.targetKind !== "npp") {
    throw badRequest("targetKind must be character or npp.");
  }
  if (!ObjectId.isValid(input.targetId)) throw badRequest("Invalid target id.");
  if (input.direction !== "for" && input.direction !== "against") {
    throw badRequest("direction must be for or against.");
  }
  if (input.mode !== "conditional" && input.mode !== "upfront") {
    throw badRequest("mode must be conditional or upfront.");
  }
  const targetId = new ObjectId(input.targetId);
  const targets = await resolveBillSwayTargets(db, bill);
  const target = targets.find(
    (entry) => entry.kind === input.targetKind && entry.id === input.targetId
  );
  if (!target) throw badRequest("That legislator cannot be lobbied on this bill.");
  if (target.hasVoted) throw conflict("That legislator has already voted on this bill.");
  if (billSwayBallotClosed(bill, target.ballotField, time.currentTurn, now)) {
    throw conflict("That ballot is no longer open for lobbying.");
  }
  const [pricing, countryLawLevers] = await Promise.all([
    loadPacPriceContext(db),
    loadCountryLawLevers(db, group.countryId),
  ]);
  const rules = pacRulesForCountry(group.countryId, countryLawLevers);
  const localPerAnchor = pacLocalPerAnchor(pricing, group.countryId);
  const minLocal = anchorToLocalAmount(rules.minSwayOfferAnchor, localPerAnchor);
  const maxLocal = anchorToLocalAmount(rules.maxSwayOfferAnchor, localPerAnchor);
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw badRequest("Offer amount must be a whole positive number.");
  }
  if (input.amount < minLocal || input.amount > maxLocal) {
    throw badRequest(`Sway offers must be between ${minLocal} and ${maxLocal} in local currency.`);
  }
  if (!canSpendActionBudget(group.actionBudget, rules.swayActionCost)) {
    throw conflict("This political group does not have enough action budget.");
  }
  if (group.treasury < input.amount) {
    throw conflict("This political group does not have enough funds for that offer.");
  }
  if (isRestrictedAtTurn(group.restrictedUntilTurn, time.currentTurn)) {
    throw forbidden(
      "This political group is under scrutiny and cannot lobby until its restriction ends."
    );
  }
  const groupIdStr = group._id;
  const activeOffers = await billSwayOffersCollection(db)
    .find({
      groupId: groupIdStr,
      billId: bill._id,
      status: { $in: ["pending", "active"] },
    })
    .toArray();
  if (activeOffers.length >= rules.maxSwayOffersPerBill) {
    throw conflict("This group already has the maximum active sway offers on this bill.");
  }
  if (
    activeOffers.some(
      (offer) =>
        offer.targetKind === input.targetKind &&
        offer.targetId.equals(targetId) &&
        offer.direction === input.direction
    )
  ) {
    throw conflict("This group already has an active offer to that legislator on this bill.");
  }
  const relationshipScore = await loadRelationshipScore(
    db,
    group._id,
    input.targetKind,
    targetId,
    rules.relationshipDefault
  );
  if (relationshipBlocksOffer(relationshipScore, rules)) {
    throw conflict(
      "This legislator's relationship with the group is too damaged to accept another offer."
    );
  }
  const anchorAmount = localToAnchorAmount(input.amount, localPerAnchor);
  const force = swayForceForOffer({
    anchorAmount,
    anchorsPerForcePoint: rules.swayAnchorsPerForcePoint,
    maxForce: rules.maxSwayForce,
    relationshipScore,
    lobbySwayCapMult: lawLever(countryLawLevers, "lobbySwayCapMult"),
  });
  const wasAlreadyRestricted = isRestrictedAtTurn(group.restrictedUntilTurn, time.currentTurn);
  const scrutiny = scrutinyAppearanceAfterAction(
    group.scrutiny,
    rules.scrutinyPerSwayOffer,
    rules.scrutinyThreshold,
    time.currentTurn,
    rules.scrutinyRestrictionTurns
  );
  const autoActive = input.targetKind === "npp";
  const moveTreasury = autoActive || false;
  const auditScandal = evaluateAuditScandal({
    groupName: group.name,
    wasAlreadyRestricted,
    restrictedUntilTurn: scrutiny.restrictedUntilTurn,
    currentTurn: time.currentTurn,
    treasuryAfterSpend: moveTreasury ? group.treasury - input.amount : group.treasury,
    maxFineLocal: anchorToLocalAmount(AUDIT_FINE_MAX_ANCHOR, localPerAnchor),
    scrutinyAfterAction: scrutiny.scrutiny,
    scrutinyThreshold: rules.scrutinyThreshold,
  });
  const totalTreasuryDebit = (moveTreasury ? input.amount : 0) + (auditScandal?.fineAmount ?? 0);
  const offer: BillSwayOffer = {
    _id: new ObjectId(),
    groupId: group._id,
    countryId: group.countryId,
    billId: bill._id,
    targetKind: input.targetKind,
    targetId,
    targetName: target.name,
    ballotField: target.ballotField,
    ballotOfficeType: target.officeType,
    direction: input.direction,
    mode: input.mode,
    amount: input.amount,
    anchorAmount,
    force,
    status: autoActive ? "active" : "pending",
    createdByCharacterId: character._id,
    createdTurn: time.currentTurn,
    acceptedTurn: autoActive ? time.currentTurn : null,
    resolvedTurn: null,
    // Omit the key when the caller supplied none: a stored null collides on
    // the sparse unique idempotencyKey index for the next unkeyed offer.
    ...(scopedIdempotencyKey ? { idempotencyKey: scopedIdempotencyKey } : {}),
    createdAt: now,
    updatedAt: now,
  };
  const forex = await isForexEnabled();
  const ledger = politicalGroupLedgerCollection(db);
  const groupSet: Record<string, unknown> = {
    scrutiny: scrutiny.scrutiny,
    updatedAt: now,
  };
  if (scrutiny.restrictedUntilTurn != null) {
    groupSet.restrictedUntilTurn = scrutiny.restrictedUntilTurn;
  }
  if (auditScandal) {
    groupSet.lastAudit = { turn: time.currentTurn, fineAmount: auditScandal.fineAmount };
  }
  const groupUpdate: Record<string, unknown> = {
    $inc: {
      actionBudget: -rules.swayActionCost,
      ...(totalTreasuryDebit > 0 ? { treasury: -totalTreasuryDebit } : {}),
    },
    $set: groupSet,
  };
  const groupFilter: Record<string, unknown> = {
    _id: group._id,
    actionBudget: { $gte: rules.swayActionCost },
    scrutiny: group.scrutiny === undefined ? { $exists: false } : group.scrutiny,
    restrictedUntilTurn:
      group.restrictedUntilTurn === undefined ? { $exists: false } : group.restrictedUntilTurn,
    ...(totalTreasuryDebit > 0 ? { treasury: { $gte: totalTreasuryDebit } } : {}),
  };

  const run = async (session?: ClientSession) => {
    const opts = session ? { session } : undefined;
    const updated = await politicalGroupsCollection(db).updateOne(groupFilter, groupUpdate, opts);
    if (updated.modifiedCount === 0) throw conflict("Group funds changed before the offer.");
    let offerInserted = false;
    let swayLedgerId: ObjectId | null = null;
    let auditLedgerId: ObjectId | null = null;
    let headFavBackup: { id: ObjectId; prev: number } | null = null;
    try {
      await billSwayOffersCollection(db).insertOne(offer, opts);
      offerInserted = true;
      if (autoActive) {
        if (input.mode === "upfront") {
          await creditSwayTarget(db, offer, input.amount, forex, session);
          const swayEntry = makePoliticalLedgerEntry({
            groupId: group._id,
            countryId: group.countryId,
            turn: time.currentTurn,
            createdAt: now,
            type: "sway_payment",
            direction: "debit",
            amount: input.amount,
            actorKind: "character",
            actorId: character._id,
            actorName: character.name,
            targetKind: "npp",
            targetId,
            targetName: target.name,
            billId: bill._id,
            memo: `Upfront lobby payment to ${input.direction === "for" ? "vote for" : "vote against"}`,
          });
          await ledger.insertOne(swayEntry, opts);
          swayLedgerId = swayEntry._id;
        } else {
          const swayEntry = makePoliticalLedgerEntry({
            groupId: group._id,
            countryId: group.countryId,
            turn: time.currentTurn,
            createdAt: now,
            type: "sway_escrow",
            direction: "debit",
            amount: input.amount,
            actorKind: "character",
            actorId: character._id,
            actorName: character.name,
            targetKind: "npp",
            targetId,
            targetName: target.name,
            billId: bill._id,
            memo: `Conditional lobby offer to ${input.direction === "for" ? "vote for" : "vote against"}`,
          });
          await ledger.insertOne(swayEntry, opts);
          swayLedgerId = swayEntry._id;
        }
      }
      if (auditScandal && auditScandal.fineAmount > 0) {
        const fineEntry = makePoliticalLedgerEntry({
          groupId: group._id,
          countryId: group.countryId,
          turn: time.currentTurn,
          createdAt: now,
          type: "audit_fine",
          direction: "debit",
          amount: auditScandal.fineAmount,
          actorKind: "system",
          actorName: "Campaign Finance Regulators",
          memo: auditScandal.memo,
        });
        await ledger.insertOne(fineEntry, opts);
        auditLedgerId = fineEntry._id;
      }
      if (auditScandal && group.headCharacterId) {
        const headChar = await charactersCollection(db).findOne(
          { _id: group.headCharacterId },
          { ...(opts ?? {}), projection: { favorability: 1 } }
        );
        if (headChar) {
          const prev = typeof headChar.favorability === "number" ? headChar.favorability : 0;
          const next = Math.max(0, Math.min(100, prev + auditScandal.approvalPenalty));
          await charactersCollection(db).updateOne(
            { _id: group.headCharacterId },
            { $set: { favorability: next, updatedAt: now } },
            opts
          );
          headFavBackup = { id: group.headCharacterId, prev };
        }
      }
      await politicalGroupRelationshipsCollection(db).updateOne(
        { groupId: group._id, targetKind: input.targetKind, targetId },
        {
          $set: { score: relationshipScore, countryId: group.countryId, updatedAt: now },
          $setOnInsert: { _id: new ObjectId() },
        },
        { ...(session ? { session } : {}), upsert: true }
      );
    } catch (error) {
      if (!session) {
        if (headFavBackup) {
          await charactersCollection(db).updateOne(
            { _id: headFavBackup.id },
            { $set: { favorability: headFavBackup.prev, updatedAt: new Date() } }
          );
        }
        if (auditLedgerId) await ledger.deleteOne({ _id: auditLedgerId });
        if (swayLedgerId) await ledger.deleteOne({ _id: swayLedgerId });
        if (offerInserted) await billSwayOffersCollection(db).deleteOne({ _id: offer._id });
        await politicalGroupsCollection(db).updateOne(
          { _id: group._id },
          {
            $inc: {
              actionBudget: rules.swayActionCost,
              ...(totalTreasuryDebit > 0 ? { treasury: totalTreasuryDebit } : {}),
            },
            $set: {
              scrutiny: group.scrutiny,
              restrictedUntilTurn: group.restrictedUntilTurn ?? null,
              lastAudit: group.lastAudit ?? null,
            },
          }
        );
      }
      throw error;
    }
  };

  try {
    await runWithOptionalTransaction(run, () => run());
  } catch (error) {
    const code = (error as { code?: number } | undefined)?.code;
    if (scopedIdempotencyKey && code === 11000) {
      const existing = await billSwayOffersCollection(db).findOne({
        idempotencyKey: scopedIdempotencyKey,
      });
      if (existing) return { offer: existing, duplicate: true };
    }
    throw error;
  }
  if (auditScandal) {
    await afterCommit(db, () =>
      createSystemNewsPost(auditScandal.headline, "election", { db })
    ).catch(() => {});
  }
  return { offer, duplicate: false };
}

export async function respondToSwayOffer(
  db: Db,
  character: Character,
  billId: ObjectId,
  offerId: ObjectId,
  action: "accept" | "reject"
): Promise<{ offer: BillSwayOffer }> {
  const now = new Date();
  const time = await getGameTime();
  const offers = billSwayOffersCollection(db);
  const offer = await offers.findOne({ _id: offerId, billId });
  if (!offer) throw notFound("Sway offer not found.");
  if (offer.targetKind !== "character" || !offer.targetId.equals(character._id)) {
    throw forbidden("This offer is not addressed to your character.");
  }
  if (offer.status !== "pending") throw conflict("This sway offer has already been handled.");
  const bill = await billsCollection(db).findOne({ _id: billId });
  if (!bill) throw notFound("Bill not found.");
  if (billSwayBallotClosed(bill, offer.ballotField, time.currentTurn, now)) {
    await offers.updateOne(
      { _id: offer._id, status: "pending" },
      { $set: { status: "expired", resolvedTurn: time.currentTurn, updatedAt: now } }
    );
    throw conflict("This ballot is no longer open for lobbying.");
  }
  if (action === "reject") {
    await offers.updateOne(
      { _id: offer._id, status: "pending" },
      { $set: { status: "rejected", resolvedTurn: time.currentTurn, updatedAt: now } }
    );
    return { offer: { ...offer, status: "rejected", resolvedTurn: time.currentTurn } };
  }
  const group = await findPoliticalGroup(db, offer.groupId);
  if (group.treasury < offer.amount)
    throw conflict("The group no longer has the funds for this offer.");
  const forex = await isForexEnabled();
  const ledger = politicalGroupLedgerCollection(db);
  const run = async (session?: ClientSession) => {
    const opts = session ? { session } : undefined;
    const groupUpdate = await politicalGroupsCollection(db).updateOne(
      { _id: group._id, treasury: { $gte: offer.amount } },
      { $inc: { treasury: -offer.amount }, $set: { updatedAt: now } },
      opts
    );
    if (groupUpdate.modifiedCount === 0)
      throw conflict("The group no longer has the funds for this offer.");
    let offerActivated = false;
    let targetCredited = false;
    try {
      const offerUpdate = await offers.updateOne(
        { _id: offer._id, status: "pending" },
        {
          $set: {
            status: "active",
            acceptedTurn: time.currentTurn,
            updatedAt: now,
          },
        },
        opts
      );
      if (offerUpdate.modifiedCount === 0)
        throw conflict("This sway offer has already been handled.");
      offerActivated = true;
      if (offer.mode === "upfront") {
        await creditSwayTarget(db, offer, offer.amount, forex, session);
        targetCredited = true;
        await ledger.insertOne(
          makePoliticalLedgerEntry({
            groupId: group._id,
            countryId: group.countryId,
            turn: time.currentTurn,
            createdAt: now,
            type: "sway_payment",
            direction: "debit",
            amount: offer.amount,
            actorKind: "character",
            actorId: offer.createdByCharacterId,
            targetKind: "character",
            targetId: offer.targetId,
            targetName: offer.targetName,
            billId: offer.billId,
            memo: `Upfront lobby payment to ${offer.direction === "for" ? "vote for" : "vote against"}`,
          }),
          opts
        );
      } else {
        await ledger.insertOne(
          makePoliticalLedgerEntry({
            groupId: group._id,
            countryId: group.countryId,
            turn: time.currentTurn,
            createdAt: now,
            type: "sway_escrow",
            direction: "debit",
            amount: offer.amount,
            actorKind: "character",
            actorId: offer.createdByCharacterId,
            targetKind: "character",
            targetId: offer.targetId,
            targetName: offer.targetName,
            billId: offer.billId,
            memo: `Conditional lobby offer to ${offer.direction === "for" ? "vote for" : "vote against"}`,
          }),
          opts
        );
      }
    } catch (error) {
      if (!session && !targetCredited) {
        if (offerActivated) {
          await offers.updateOne(
            { _id: offer._id, status: "active" },
            { $set: { status: "pending", acceptedTurn: null, updatedAt: new Date() } }
          );
        }
        await politicalGroupsCollection(db).updateOne(
          { _id: group._id },
          { $inc: { treasury: offer.amount }, $set: { updatedAt: new Date() } }
        );
      }
      throw error;
    }
  };
  await runWithOptionalTransaction(run, () => run());
  if (offer.mode === "upfront") {
    const thresholds = await loadTxThresholds(db);
    await emitTxBulk(
      db,
      [
        makePacContributionTx({
          characterId: offer.targetId,
          characterName: offer.targetName,
          amount: offer.amount,
          countryId: offer.countryId,
          turn: time.currentTurn,
          createdAt: now,
          groupId: group._id,
          groupName: group.name,
          memo: "Upfront sway payment",
        }),
      ],
      thresholds
    );
  }
  const updated = await offers.findOne({ _id: offer._id });
  return { offer: updated ?? offer };
}

export async function listBillSwayOffers(
  db: Db,
  billId: ObjectId,
  viewerCharacterId?: ObjectId | null
) {
  const offers = await billSwayOffersCollection(db)
    .find({ billId })
    .sort({ createdAt: -1 })
    .limit(100)
    .toArray();
  const groupIds = [...new Set(offers.map((offer) => offer.groupId.toHexString()))].map(
    (id) => new ObjectId(id)
  );
  const groups = groupIds.length
    ? await politicalGroupsCollection(db)
        .find({ _id: { $in: groupIds } }, { projection: { _id: 1, name: 1, kind: 1 } })
        .toArray()
    : [];
  const groupById = new Map(groups.map((group) => [group._id.toString(), group]));
  const rows = offers.map((offer) => {
    const group = groupById.get(offer.groupId.toString());
    return {
      offerId: offer._id.toString(),
      groupId: offer.groupId.toString(),
      countryId: offer.countryId,
      groupName: group?.name ?? "Political group",
      groupKind: group?.kind ?? "player",
      targetKind: offer.targetKind,
      targetId: offer.targetId.toString(),
      targetName: offer.targetName,
      direction: offer.direction,
      mode: offer.mode,
      amount: offer.amount,
      status: offer.status,
      createdTurn: offer.createdTurn,
      acceptedTurn: offer.acceptedTurn ?? null,
      resolvedTurn: offer.resolvedTurn ?? null,
    };
  });
  const pendingForViewer = viewerCharacterId
    ? offers
        .filter(
          (offer) =>
            offer.status === "pending" &&
            offer.targetKind === "character" &&
            offer.targetId.equals(viewerCharacterId)
        )
        .map((offer) => ({
          offerId: offer._id.toString(),
          groupId: offer.groupId.toString(),
          countryId: offer.countryId,
          groupName: groupById.get(offer.groupId.toString())?.name ?? "Political group",
          direction: offer.direction,
          mode: offer.mode,
          amount: offer.amount,
          createdTurn: offer.createdTurn,
        }))
    : [];
  return { offers: rows, pendingForViewer };
}

export interface SwayVotingOffer {
  direction: "for" | "against";
  force: number;
  ballotField: SwayBallotField;
}

export async function loadSwayOffersForVoting(
  db: Db,
  bills: readonly Bill[]
): Promise<Map<string, Map<string, SwayVotingOffer[]>>> {
  const result = new Map<string, Map<string, SwayVotingOffer[]>>();
  if (bills.length === 0) return result;
  let offers: BillSwayOffer[] = [];
  try {
    const collection = billSwayOffersCollection(db);
    if (collection && typeof collection.find === "function") {
      offers = await collection
        .find({
          billId: { $in: bills.map((bill) => bill._id) },
          targetKind: "npp",
          status: "active",
        })
        .toArray();
    }
  } catch {
    return result;
  }
  const billById = new Map(bills.map((bill) => [bill._id.toString(), bill]));
  for (const offer of offers) {
    const bill = billById.get(offer.billId.toString());
    if (!bill) continue;
    const billKey = offer.billId.toString();
    const nppKey = offer.targetId.toString();
    const ballotField = offer.ballotField ?? resolveBillVoteField(bill);
    let billMap = result.get(billKey);
    if (!billMap) {
      billMap = new Map();
      result.set(billKey, billMap);
    }
    const list = billMap.get(nppKey) ?? [];
    const existing = list.find(
      (entry) => entry.direction === offer.direction && entry.ballotField === ballotField
    );
    if (existing) {
      existing.force += offer.force;
    } else {
      list.push({ direction: offer.direction, force: offer.force, ballotField });
    }
    billMap.set(nppKey, list);
  }
  return result;
}
