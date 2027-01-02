import { ObjectId, type ClientSession, type Db } from "mongodb";
import { badRequest, conflict, forbidden, notFound } from "@/lib/api/errors";
import type { Character } from "@/lib/db/types/character";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { billsCollection } from "@/lib/db/repositories/bills";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { placeInstantAdOrder } from "@/lib/politicalMedia/instantAds";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { statesCollection } from "@/lib/db/repositories/states";
import {
  politicalGroupLedgerCollection,
  politicalGroupsCollection,
} from "@/lib/db/repositories/politicalGroups";
import { COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS } from "@/lib/constants/countries";
import { runWithOptionalTransaction } from "@/lib/db/runWithOptionalTransaction";
import { afterCommit } from "@/lib/db/sessionDb";
import { createSystemNewsPost } from "@/lib/news";
import { getGameTime } from "@/lib/time/gameTime";
import { findPoliticalGroup, isPoliticalGroupHead, loadCountryLawLevers } from "../access";
import { makePoliticalLedgerEntry } from "../ledger";
import { loadPacPriceContext, pacLocalPerAnchor } from "../pricing";
import { anchorToLocalAmount, pacRulesForCountry } from "../rules/config";
import {
  AD_ACTION_COST,
  combinedAds as combineTargetedAds,
  planAdPurchase,
  type AdDirection,
} from "@/lib/campaignTargeting/rules";
import { quoteAdAudience } from "@/lib/campaignTargeting/adQuote";
import { AUDIT_FINE_MAX_ANCHOR, evaluateAuditScandal } from "../rules/auditScandal";
import { applyRecordAttackAdMultiplier, evaluateRecordAttackAd } from "../rules/recordAttackAd";
import { canSpendActionBudget, canSpendWithinCap } from "../rules/spending";
import { isRestrictedAtTurn, scrutinyAppearanceAfterAction } from "../rules/scrutiny";
import { isPresidentialElectionType, raceSpendSummary } from "../rules/view";

export interface PacAdPurchaseInput {
  candidateId: string;
  stateId: string;
  dimension: string;
  bucket: string;
  count: number;
  direction: AdDirection;
  citedBillId?: string;
  idempotencyKey?: string;
}

async function loadPacAdContext(
  db: Db,
  groupCountryId: string,
  candidateId: string,
  stateId: string,
  count: number,
  direction: AdDirection
) {
  if (!ObjectId.isValid(candidateId)) throw badRequest("Invalid candidate id.");
  const candidate = await electionCandidatesCollection(db).findOne({
    _id: new ObjectId(candidateId),
    status: "active",
  });
  if (!candidate) throw notFound("Active candidate not found.");
  const election = await electionsCollection(db).findOne({ _id: candidate.electionId });
  if (!election) throw notFound("Election not found.");
  if (election.countryId !== groupCountryId) {
    throw forbidden("The candidate is outside this group's country.");
  }
  const time = await getGameTime();
  if (
    election.status !== "active" ||
    (election.endTurn != null && time.currentTurn >= election.endTurn) ||
    (election.startTurn != null && time.currentTurn < election.startTurn) ||
    candidate.campaignSuspended
  ) {
    throw badRequest("This race is not accepting campaign spending.");
  }
  const owner =
    candidate.isNPP && candidate.nppId
      ? await nppsCollection(db).findOne(
          { _id: candidate.nppId },
          { projection: { name: 1, policies: 1, homeState: 1 } }
        )
      : await charactersCollection(db).findOne(
          { _id: candidate.characterId },
          { projection: { name: 1, policies: 1, homeState: 1 } }
        );
  if (!owner) throw notFound("Candidate owner not found.");
  const isPresidential = isPresidentialElectionType(election.electionType);
  if (
    election.electionType === "president" &&
    COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS.has(election.countryId)
  ) {
    throw badRequest("This presidential contest does not use demographic ad targeting.");
  }
  if (election.state !== stateId && election.state !== election.countryId) {
    throw forbidden("That region is outside this election.");
  }
  if (!isPresidential && stateId !== owner.homeState) {
    throw forbidden("Target the candidate's home state. Other states require a presidential race.");
  }
  const characterOwner =
    candidate.isNPP || !candidate.characterId
      ? null
      : await charactersCollection(db).findOne(
          { _id: candidate.characterId },
          { projection: { targetedAds: 1 } }
        );
  const ads = combineTargetedAds(candidate.targetedAds, characterOwner?.targetedAds);
  const policies = {
    economic: owner.policies?.economic ?? 0,
    social: owner.policies?.social ?? 0,
  };
  const quote = await quoteAdAudience(
    db,
    groupCountryId as CountryId,
    stateId,
    policies,
    ads,
    candidate.targetedAdsRevision ?? 0,
    time.currentTurn,
    count,
    direction
  );
  return {
    election,
    candidate,
    ads,
    quote,
    currentTurn: time.currentTurn,
    ownerName: owner.name ?? candidate.characterName ?? "Candidate",
  };
}

export async function quotePacAds(
  db: Db,
  groupId: ObjectId,
  input: {
    candidateId: string;
    stateId: string;
    count?: number;
    direction?: AdDirection;
  }
) {
  const group = await findPoliticalGroup(db, groupId);
  if (!pacRulesForCountry(group.countryId).enabled) {
    throw forbidden("Political groups are not enabled in this country.");
  }
  const count = input.count ?? 1;
  const direction = input.direction ?? "support";
  const [context, pricing, countryLawLevers] = await Promise.all([
    loadPacAdContext(db, group.countryId, input.candidateId, input.stateId, count, direction),
    loadPacPriceContext(db),
    loadCountryLawLevers(db, group.countryId),
  ]);
  const rules = pacRulesForCountry(group.countryId, countryLawLevers);
  const localPerAnchor = pacLocalPerAnchor(pricing, group.countryId);
  const perRaceSpendCap = anchorToLocalAmount(rules.perRaceSpendCapAnchor, localPerAnchor);
  const currentRaceSpend = group.raceSpend?.[context.election._id.toString()] ?? 0;
  return {
    ...context,
    raceSpend: raceSpendSummary(perRaceSpendCap, currentRaceSpend),
  };
}

export async function purchasePacAd(
  db: Db,
  character: Character,
  groupId: ObjectId,
  input: PacAdPurchaseInput
): Promise<{
  success: true;
  duplicate?: boolean;
  cost: number;
  actions: number;
  bonus: number;
  auditFine?: number;
  recordAttackMultiplier?: number;
}> {
  const now = new Date();
  const group = await findPoliticalGroup(db, groupId);
  if (!pacRulesForCountry(group.countryId).enabled) {
    throw forbidden("Political groups are not enabled in this country.");
  }
  if (!isPoliticalGroupHead(group, character._id)) {
    throw forbidden("Only the lobby head can buy campaign ads.");
  }
  if (!Number.isInteger(input.count) || input.count < 1) {
    throw badRequest("Ad action count must be a positive whole number.");
  }
  if (input.direction !== "support" && input.direction !== "oppose") {
    throw badRequest("direction must be support or oppose.");
  }
  const scopedIdempotencyKey = input.idempotencyKey
    ? `${group._id.toHexString()}:${character._id.toHexString()}:${input.idempotencyKey}`
    : undefined;
  if (scopedIdempotencyKey) {
    const existing = await politicalGroupLedgerCollection(db).findOne({
      idempotencyKey: scopedIdempotencyKey,
    });
    if (existing) {
      return {
        success: true,
        duplicate: true,
        cost: existing.amount,
        actions: 0,
        bonus: 0,
      };
    }
  }
  const [pricing, context, countryLawLevers] = await Promise.all([
    loadPacPriceContext(db),
    loadPacAdContext(
      db,
      group.countryId,
      input.candidateId,
      input.stateId,
      input.count,
      input.direction
    ),
    loadCountryLawLevers(db, group.countryId),
  ]);
  const rules = pacRulesForCountry(group.countryId, countryLawLevers);
  const localPerAnchor = pacLocalPerAnchor(pricing, group.countryId);
  const target = context.quote.targets.find(
    (entry) => entry.dimension === input.dimension && entry.bucket === input.bucket
  );
  if (!target) throw badRequest("That ad target is not available for this race.");
  if (input.count > target.maxCount || input.count > context.quote.maxCount) {
    throw conflict("That ad target cannot accept that many actions right now.");
  }
  const cost = Math.round(target.cost * input.count);
  const actions = AD_ACTION_COST * input.count;
  const perRaceCap = anchorToLocalAmount(rules.perRaceSpendCapAnchor, localPerAnchor);
  const currentRaceSpend = group.raceSpend?.[context.election._id.toString()];
  if (!canSpendWithinCap(currentRaceSpend ?? 0, cost, perRaceCap)) {
    throw conflict("This race is at the PAC spending cap.");
  }
  if (!canSpendActionBudget(group.actionBudget, actions)) {
    throw conflict("This political group does not have enough action budget.");
  }
  if (group.treasury < cost) throw conflict("This political group does not have enough funds.");
  if (isRestrictedAtTurn(group.restrictedUntilTurn, context.currentTurn)) {
    throw forbidden(
      "This political group is under scrutiny and cannot spend until its restriction ends."
    );
  }
  const basePlanned = planAdPurchase(
    context.candidate.targetedAds ?? [],
    { ...target, stateId: input.stateId },
    context.currentTurn,
    input.count,
    input.direction
  );
  if (!basePlanned) throw conflict("This ad target is already at the bonus cap.");

  const trimmedCitedBillId = input.citedBillId?.trim() ?? "";
  let recordAttack: {
    billId: ObjectId;
    billTitle: string;
    voteLabel: "Yea" | "Nay";
    multiplier: number;
    headline: string;
  } | null = null;
  let planned = basePlanned;

  if (trimmedCitedBillId.length > 0) {
    if (input.direction !== "oppose") {
      throw badRequest("Vote-record citations can only be attached to oppose ads.");
    }
    if (!ObjectId.isValid(trimmedCitedBillId)) {
      throw badRequest("Invalid cited bill id.");
    }
    const citedBillId = new ObjectId(trimmedCitedBillId);
    const citedBill = await billsCollection(db).findOne({ _id: citedBillId });
    if (!citedBill) throw notFound("Cited bill not found.");
    const billCountry = citedBill.countryId ?? "US";
    if (billCountry !== group.countryId) {
      throw forbidden("That bill is outside this group's country.");
    }
    const voterKey =
      context.candidate.isNPP && context.candidate.nppId
        ? `npp_${context.candidate.nppId.toHexString()}`
        : (context.candidate.characterId?.toHexString() ?? "");
    const evaluated = evaluateRecordAttackAd({
      direction: input.direction,
      bill: {
        status: citedBill.status,
        title: citedBill.title,
        votes: citedBill.votes,
        otherChamberVotes: citedBill.otherChamberVotes,
        vetoOverrideVotes: citedBill.vetoOverrideVotes,
      },
      voterKey,
      groupName: group.name,
      targetName: context.ownerName,
    });
    if (!evaluated.ok) {
      throw badRequest(evaluated.error);
    }
    recordAttack = {
      billId: citedBill._id,
      billTitle: evaluated.billTitle,
      voteLabel: evaluated.voteLabel,
      multiplier: evaluated.multiplier,
      headline: evaluated.headline,
    };
    planned = applyRecordAttackAdMultiplier(
      basePlanned,
      context.candidate.targetedAds ?? [],
      { stateId: input.stateId, dimension: input.dimension, bucket: input.bucket },
      context.currentTurn,
      evaluated.multiplier
    );
  }

  const wasAlreadyRestricted = isRestrictedAtTurn(group.restrictedUntilTurn, context.currentTurn);
  const scrutiny = scrutinyAppearanceAfterAction(
    group.scrutiny,
    rules.scrutinyPerAdAction * input.count,
    rules.scrutinyThreshold,
    context.currentTurn,
    rules.scrutinyRestrictionTurns
  );
  const auditScandal = evaluateAuditScandal({
    groupName: group.name,
    wasAlreadyRestricted,
    restrictedUntilTurn: scrutiny.restrictedUntilTurn,
    currentTurn: context.currentTurn,
    treasuryAfterSpend: group.treasury - cost,
    maxFineLocal: anchorToLocalAmount(AUDIT_FINE_MAX_ANCHOR, localPerAnchor),
    scrutinyAfterAction: scrutiny.scrutiny,
    scrutinyThreshold: rules.scrutinyThreshold,
  });
  const totalTreasuryDebit = cost + (auditScandal?.fineAmount ?? 0);

  const candidateFilter: Record<string, unknown> = {
    _id: context.candidate._id,
    status: "active",
    campaignSuspended: { $ne: true },
  };
  if (typeof context.candidate.targetedAdsRevision === "number") {
    candidateFilter.targetedAdsRevision = context.candidate.targetedAdsRevision;
  } else {
    candidateFilter.$or = [
      { targetedAdsRevision: { $exists: false } },
      { targetedAdsRevision: null },
    ];
  }
  const groupFilter: Record<string, unknown> = {
    _id: group._id,
    treasury: { $gte: totalTreasuryDebit },
    actionBudget: { $gte: actions },
    scrutiny: group.scrutiny === undefined ? { $exists: false } : group.scrutiny,
    restrictedUntilTurn:
      group.restrictedUntilTurn === undefined ? { $exists: false } : group.restrictedUntilTurn,
  };
  if (currentRaceSpend === undefined) {
    groupFilter[`raceSpend.${context.election._id}`] = { $exists: false };
  } else {
    groupFilter[`raceSpend.${context.election._id}`] = currentRaceSpend;
  }
  const groupSet: Record<string, unknown> = {
    scrutiny: scrutiny.scrutiny,
    updatedAt: now,
  };
  if (scrutiny.restrictedUntilTurn != null) {
    groupSet.restrictedUntilTurn = scrutiny.restrictedUntilTurn;
  }
  if (auditScandal) {
    groupSet.lastAudit = { turn: context.currentTurn, fineAmount: auditScandal.fineAmount };
  }
  const ledger = politicalGroupLedgerCollection(db);

  const run = async (session?: ClientSession) => {
    const opts = session ? { session } : undefined;
    const before = await politicalGroupsCollection(db).findOne({ _id: group._id }, opts);
    if (!before) throw notFound("Political group not found");
    const debit = await politicalGroupsCollection(db).updateOne(
      groupFilter,
      {
        $inc: {
          treasury: -totalTreasuryDebit,
          actionBudget: -actions,
          [`raceSpend.${context.election._id}`]: cost,
        },
        $set: groupSet,
      },
      opts
    );
    if (debit.modifiedCount === 0) throw conflict("Group funds changed before the ad purchase.");
    let adLedgerId: ObjectId | null = null;
    let auditLedgerId: ObjectId | null = null;
    let candidateUpdated = false;
    let headFavBackup: { id: ObjectId; prev: number } | null = null;
    try {
      const update = await electionCandidatesCollection(db).updateOne(
        candidateFilter,
        { $set: { targetedAds: planned }, $inc: { targetedAdsRevision: 1 } },
        opts
      );
      if (update.modifiedCount === 0) throw conflict("Campaign changed before the ad purchase.");
      candidateUpdated = true;
      const adEntry = makePoliticalLedgerEntry({
        groupId: group._id,
        countryId: group.countryId,
        turn: context.currentTurn,
        createdAt: now,
        type: "ad_spend",
        direction: "debit",
        amount: cost,
        actorKind: "character",
        actorId: character._id,
        actorName: character.name,
        targetKind: "candidate",
        targetId: context.candidate._id,
        targetName: context.ownerName,
        electionId: context.election._id,
        candidateId: context.candidate._id,
        citedBillId: recordAttack?.billId,
        citedBillTitle: recordAttack?.billTitle,
        memo: recordAttack
          ? `Oppose campaign ad citing ${recordAttack.voteLabel} vote on "${recordAttack.billTitle}"`
          : `${input.direction === "support" ? "Support" : "Oppose"} campaign ad`,
        idempotencyKey: scopedIdempotencyKey,
      });
      await ledger.insertOne(adEntry, opts);
      adLedgerId = adEntry._id;
      if (auditScandal && auditScandal.fineAmount > 0) {
        const fineEntry = makePoliticalLedgerEntry({
          groupId: group._id,
          countryId: group.countryId,
          turn: context.currentTurn,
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
    } catch (error) {
      if (!session) {
        if (headFavBackup) {
          await charactersCollection(db).updateOne(
            { _id: headFavBackup.id },
            { $set: { favorability: headFavBackup.prev, updatedAt: new Date() } }
          );
        }
        if (auditLedgerId) await ledger.deleteOne({ _id: auditLedgerId });
        if (adLedgerId) await ledger.deleteOne({ _id: adLedgerId });
        if (candidateUpdated) {
          await electionCandidatesCollection(db).updateOne(
            { _id: context.candidate._id },
            {
              $set: { targetedAds: context.candidate.targetedAds ?? [] },
              $inc: { targetedAdsRevision: -1 },
            }
          );
        }
        await politicalGroupsCollection(db).updateOne(
          { _id: group._id },
          {
            $inc: {
              treasury: totalTreasuryDebit,
              actionBudget: actions,
              [`raceSpend.${context.election._id}`]: -cost,
            },
            $set: {
              scrutiny: before.scrutiny,
              restrictedUntilTurn: before.restrictedUntilTurn ?? null,
              lastAudit: before.lastAudit ?? null,
              updatedAt: new Date(),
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
    if (input.idempotencyKey && code === 11000) {
      return { success: true, duplicate: true, cost, actions, bonus: 0 };
    }
    throw error;
  }

  const gameConfig = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { politicalMediaMarketEnabled: 1 } }
  );
  if (gameConfig?.politicalMediaMarketEnabled) {
    await placeInstantAdOrder(db, {
      source: "pac_ad",
      turn: context.currentTurn,
      countryId: group.countryId,
      stateId: input.stateId,
      payer: {
        collection: "politicalGroups",
        documentId: group._id,
        path: "treasury",
        currencyCode: COUNTRY_CURRENCY_MAP[group.countryId as CountryId] ?? "USD",
        localPerAnchor: context.quote.rate,
        amountLocal: cost,
      },
    });
  }

  if (recordAttack) {
    await afterCommit(db, () =>
      createSystemNewsPost(recordAttack.headline, "election", { db })
    ).catch(() => {});
  }
  if (auditScandal) {
    await afterCommit(db, () =>
      createSystemNewsPost(auditScandal.headline, "election", { db })
    ).catch(() => {});
  }

  const purchased = planned.find(
    (ad) =>
      ad.stateId === input.stateId &&
      ad.dimension === input.dimension &&
      ad.bucket === input.bucket &&
      (ad.direction ?? "support") === input.direction
  );
  return {
    success: true,
    cost,
    actions,
    bonus: purchased?.bonus ?? 0,
    ...(auditScandal ? { auditFine: auditScandal.fineAmount } : {}),
    ...(recordAttack ? { recordAttackMultiplier: recordAttack.multiplier } : {}),
  };
}

export interface PacAdCandidateOption {
  candidateId: string;
  candidateName: string;
  electionId: string;
  electionName: string;
  stateId: string;
  isPresidential: boolean;
  isNPP: boolean;
  spentInRace: number;
}

export async function listPacAdOptions(db: Db, groupId: ObjectId) {
  const [group, time] = await Promise.all([findPoliticalGroup(db, groupId), getGameTime()]);
  const [elections, stateDocs, pricing, countryLawLevers] = await Promise.all([
    electionsCollection(db)
      .find(
        { countryId: group.countryId, status: "active" },
        {
          projection: {
            _id: 1,
            countryId: 1,
            electionType: 1,
            state: 1,
            startTurn: 1,
            endTurn: 1,
          },
        }
      )
      .toArray(),
    statesCollection(db)
      .find({ countryId: group.countryId }, { projection: { _id: 1, name: 1 } })
      .sort({ name: 1 })
      .toArray(),
    loadPacPriceContext(db),
    loadCountryLawLevers(db, group.countryId),
  ]);
  const rules = pacRulesForCountry(group.countryId, countryLawLevers);
  const localPerAnchor = pacLocalPerAnchor(pricing, group.countryId);
  const perRaceSpendCap = anchorToLocalAmount(rules.perRaceSpendCapAnchor, localPerAnchor);
  const states = stateDocs.map((row) => ({
    id: String(row._id),
    name: row.name ?? String(row._id),
  }));
  const validStateIds = new Set(states.map((row) => row.id));

  const eligibleElections = elections.filter((election) => {
    if (election.endTurn != null && time.currentTurn >= election.endTurn) return false;
    if (election.startTurn != null && time.currentTurn < election.startTurn) return false;
    if (
      election.electionType === "president" &&
      COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS.has(election.countryId)
    ) {
      return false;
    }
    return true;
  });
  if (eligibleElections.length === 0) {
    return { candidates: [] as PacAdCandidateOption[], states, perRaceSpendCap };
  }
  const candidates = await electionCandidatesCollection(db)
    .find(
      {
        electionId: { $in: eligibleElections.map((election) => election._id) },
        status: "active",
        campaignSuspended: { $ne: true },
      },
      {
        projection: {
          _id: 1,
          electionId: 1,
          characterId: 1,
          nppId: 1,
          isNPP: 1,
          characterName: 1,
          party: 1,
        },
      }
    )
    .limit(500)
    .toArray();
  const electionById = new Map(
    eligibleElections.map((election) => [election._id.toString(), election])
  );
  const characterIds = candidates
    .filter((candidate) => !candidate.isNPP && candidate.characterId)
    .map((candidate) => candidate.characterId);
  const nppIds = candidates
    .filter((candidate) => candidate.isNPP && candidate.nppId)
    .map((candidate) => candidate.nppId!)
    .filter(Boolean);
  const [characters, npps] = await Promise.all([
    characterIds.length
      ? charactersCollection(db)
          .find({ _id: { $in: characterIds } }, { projection: { _id: 1, name: 1, homeState: 1 } })
          .toArray()
      : [],
    nppIds.length
      ? nppsCollection(db)
          .find({ _id: { $in: nppIds } }, { projection: { _id: 1, name: 1, homeState: 1 } })
          .toArray()
      : [],
  ]);
  const charById = new Map(characters.map((row) => [row._id.toString(), row]));
  const nppById = new Map(npps.map((row) => [row._id.toString(), row]));
  const options = candidates.flatMap((candidate): PacAdCandidateOption[] => {
    const election = electionById.get(candidate.electionId.toString());
    if (!election) return [];
    const owner = candidate.isNPP
      ? candidate.nppId
        ? nppById.get(candidate.nppId.toString())
        : undefined
      : candidate.characterId
        ? charById.get(candidate.characterId.toString())
        : undefined;
    if (!owner) return [];
    const isPresidential = isPresidentialElectionType(election.electionType);
    let stateId: string | undefined;
    if (isPresidential) {
      if (owner.homeState && (validStateIds.size === 0 || validStateIds.has(owner.homeState))) {
        stateId = owner.homeState;
      } else {
        stateId = states[0]?.id;
      }
    } else {
      if (!election.state || owner.homeState !== election.state) return [];
      stateId = election.state;
    }
    if (!stateId) return [];
    return [
      {
        candidateId: candidate._id.toString(),
        candidateName: owner.name ?? candidate.characterName ?? "Candidate",
        electionId: election._id.toString(),
        electionName: `${election.state} ${formatElectionTypeLabel(election.electionType, election.countryId)}`,
        stateId,
        isPresidential,
        isNPP: Boolean(candidate.isNPP),
        spentInRace: group.raceSpend?.[election._id.toString()] ?? 0,
      },
    ];
  });
  options.sort(
    (a, b) =>
      Number(a.isNPP) - Number(b.isNPP) ||
      a.electionName.localeCompare(b.electionName) ||
      a.candidateName.localeCompare(b.candidateName)
  );
  return { candidates: options, states, perRaceSpendCap };
}
