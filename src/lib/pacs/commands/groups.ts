import { ObjectId, type ClientSession, type Db } from "mongodb";
import { badRequest, conflict, forbidden, notFound } from "@/lib/api/errors";
import type { Character } from "@/lib/db/types/character";
import type { PoliticalGroup } from "@/lib/db/types/politicalGroup";
import {
  politicalGroupContributionsCollection,
  politicalGroupHeadVotesCollection,
  politicalGroupLedgerCollection,
  politicalGroupMembershipsCollection,
  politicalGroupsCollection,
} from "@/lib/db/repositories/politicalGroups";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { corporateDiscretionaryCashGuard } from "@/lib/corporations/rules/discretionaryCash";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { localCampaignBalance } from "@/lib/currency/campaignBalance";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { runWithOptionalTransaction } from "@/lib/db/runWithOptionalTransaction";
import { getGameTime } from "@/lib/time/gameTime";
import {
  getNewCharacterTransferBarrier,
  NEW_CHARACTER_TRANSFER_BARRIER_TURNS,
} from "@/lib/character/rules/newCharacterTransferBarrier";
import {
  campaignFundsField,
  findPoliticalGroup,
  isPoliticalGroupHead,
  loadCountryLawLevers,
} from "../access";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { loadCountryPacContributionLaw } from "../contributionLaws";
import { makePoliticalLedgerEntry } from "../ledger";
import { loadPacPriceContext, pacLocalPerAnchor } from "../pricing";
import { anchorToLocalAmount, pacRulesForCountry } from "../rules/config";
import { lastOfficeExitTurn } from "@/lib/careerPosts/rules";
import { PAC_CONTRIBUTION_CYCLE_TURNS, pacCoolingOffEndsTurn } from "../rules/contributionLaws";
import {
  clampDisbursementPct,
  distributeProRata,
  eligiblePlayerContributions,
  votingPowerShares,
  type ContributionWeight,
} from "../rules/contributions";
import { headVoteTally, totalVotingPower, winningHeadCandidate } from "../rules/governance";
import { isSponsoredGroup } from "../sponsorControl";

export interface CreatePoliticalGroupInput {
  name: string;
  policyArea: string;
  description?: string;
  idempotencyKey?: string;
}

export interface ContributeInput {
  contributor: "character" | "corporation";
  /** For character contributions: campaign funds (default) or personal wealth. */
  fundingSource?: "campaign" | "personal";
  corporationId?: string;
  amount: number;
  idempotencyKey?: string;
}

export interface HeadVoteInput {
  voter: "character" | "corporation";
  corporationId?: string;
  candidateCharacterId: string;
}

async function requireOwnCharacter(
  db: Db,
  characterId: ObjectId,
  session?: ClientSession
): Promise<Character> {
  const character = await charactersCollection(db).findOne({ _id: characterId }, { session });
  if (!character) throw notFound("Character not found");
  return character;
}

export async function createPoliticalGroup(
  db: Db,
  character: Character,
  input: CreatePoliticalGroupInput
): Promise<{ group: PoliticalGroup; duplicate: boolean }> {
  const now = new Date();
  const countryId = character.countryId ?? "US";
  const [time, pricing, countryLawLevers] = await Promise.all([
    getGameTime(),
    loadPacPriceContext(db),
    loadCountryLawLevers(db, countryId),
  ]);
  const rules = pacRulesForCountry(countryId, countryLawLevers);
  if (!rules.enabled) throw forbidden("Political groups are not enabled in this country.");
  const localPerAnchor = pacLocalPerAnchor(pricing, countryId);
  const costLocal = anchorToLocalAmount(rules.charterCostAnchor, localPerAnchor);
  const costActions = rules.charterActionCost;
  const name = input.name.trim();
  const policyArea = input.policyArea.trim();
  if (name.length < 2 || name.length > 60)
    throw badRequest("Group name must be 2 to 60 characters.");
  if (policyArea.length < 2 || policyArea.length > 40) {
    throw badRequest("Policy area must be 2 to 40 characters.");
  }
  if (input.description && input.description.length > 240) {
    throw badRequest("Description must be 240 characters or fewer.");
  }
  const sourceKey = input.idempotencyKey
    ? `player:${character._id.toHexString()}:${input.idempotencyKey}`
    : `player:${character._id.toHexString()}:${new ObjectId().toHexString()}`;
  const existing = await politicalGroupsCollection(db).findOne({ sourceKey });
  if (existing) return { group: existing, duplicate: true };

  const forex = await isForexEnabled();
  const fundsField = campaignFundsField(forex);

  const run = async (session?: ClientSession) => {
    const opts = session ? { session } : undefined;
    const existingMembership = await politicalGroupMembershipsCollection(db).findOne(
      { characterId: character._id },
      opts
    );
    if (existingMembership) {
      throw conflict(
        "You already belong to a political group. Leave it before founding a new one."
      );
    }
    const fresh = await requireOwnCharacter(db, character._id, session);
    if (Math.floor(fresh.actions ?? 0) < costActions) {
      throw conflict(
        `Founding a political group needs ${costActions} action${costActions === 1 ? "" : "s"}.`
      );
    }
    if (localCampaignBalance(fresh, forex) < costLocal) {
      throw conflict("You need more campaign funds to pay the charter fee.");
    }
    const debit = await charactersCollection(db).updateOne(
      {
        _id: character._id,
        actions: { $gte: costActions },
        ...(forex
          ? { "currencyBalances.campaign": { $gte: costLocal } }
          : { funds: { $gte: costLocal } }),
      },
      { $inc: { actions: -costActions, [fundsField]: -costLocal }, $set: { updatedAt: now } },
      opts
    );
    if (debit.modifiedCount === 0)
      throw conflict("Your character changed before the group could be founded.");
    const group: PoliticalGroup = {
      _id: new ObjectId(),
      sourceKey,
      name,
      countryId,
      kind: "player",
      policyArea,
      description: input.description?.trim() || undefined,
      createdByCharacterId: character._id,
      headCharacterId: character._id,
      treasury: 0,
      actionBudget: rules.defaultActionBudget,
      disbursementPct: 0,
      scrutiny: 0,
      restrictedUntilTurn: null,
      unallocatedReceipts: 0,
      raceSpend: {},
      createdAt: now,
      updatedAt: now,
    };
    let groupInserted = false;
    try {
      await politicalGroupsCollection(db).insertOne(group, opts);
      groupInserted = true;
      await politicalGroupMembershipsCollection(db).insertOne(
        {
          _id: new ObjectId(),
          groupId: group._id,
          countryId,
          characterId: character._id,
          characterName: fresh.name,
          joinedTurn: time.currentTurn,
          joinedAt: now,
        },
        opts
      );
    } catch (error) {
      if (!session) {
        if (groupInserted) {
          await politicalGroupsCollection(db).deleteOne({ _id: group._id });
        }
        await charactersCollection(db).updateOne(
          { _id: character._id },
          {
            $inc: { actions: costActions, [fundsField]: costLocal },
            $set: { updatedAt: new Date() },
          }
        );
      }
      const code = (error as { code?: number } | undefined)?.code;
      if (code === 11000) {
        throw conflict(
          "You already belong to a political group. Leave it before founding a new one."
        );
      }
      throw error;
    }
    return group;
  };

  const group = await runWithOptionalTransaction(run, () => run());
  return { group, duplicate: false };
}

export async function joinPoliticalGroup(
  db: Db,
  character: Character,
  groupId: ObjectId
): Promise<{ joined: boolean }> {
  const now = new Date();
  const time = await getGameTime();
  const group = await findPoliticalGroup(db, groupId);
  if (!pacRulesForCountry(group.countryId).enabled) {
    throw forbidden("Political groups are not enabled in this country.");
  }
  if ((character.countryId ?? "US") !== group.countryId) {
    throw forbidden("You can only join a political group in your own country.");
  }
  const memberships = politicalGroupMembershipsCollection(db);
  const existing = await memberships.findOne({ characterId: character._id });
  if (existing) {
    if (existing.groupId.equals(group._id)) return { joined: false };
    throw conflict("You may only belong to one political group at a time.");
  }
  await memberships.insertOne({
    _id: new ObjectId(),
    groupId: group._id,
    countryId: group.countryId,
    characterId: character._id,
    characterName: character.name,
    joinedTurn: time.currentTurn,
    joinedAt: now,
  });
  return { joined: true };
}

async function reconcileNonSponsoredHead(
  db: Db,
  group: PoliticalGroup,
  now: Date
): Promise<{ headChanged: boolean; winnerCharacterId: string | null }> {
  if (isSponsoredGroup(group.kind)) {
    return { headChanged: false, winnerCharacterId: null };
  }
  const [contributions, votes, members, countryLawLevers] = await Promise.all([
    politicalGroupContributionsCollection(db).find({ groupId: group._id }).toArray(),
    politicalGroupHeadVotesCollection(db).find({ groupId: group._id }).toArray(),
    politicalGroupMembershipsCollection(db)
      .find({ groupId: group._id }, { projection: { characterId: 1 } })
      .toArray(),
    loadCountryLawLevers(db, group.countryId),
  ]);
  const rules = pacRulesForCountry(group.countryId, countryLawLevers);
  const contributionWeights: ContributionWeight[] = contributions.map((entry) => ({
    contributorKind: entry.contributorKind,
    contributorId: entry.contributorId.toString(),
    totalContributed: entry.totalContributed,
  }));
  const eligibleCandidates = new Set(members.map((member) => member.characterId.toString()));
  const tally = headVoteTally(
    votes.map((vote) => ({
      voterKind: vote.voterKind,
      voterId: vote.voterId.toString(),
      candidateCharacterId: vote.candidateCharacterId.toString(),
    })),
    contributionWeights,
    eligibleCandidates
  );
  const total = totalVotingPower(contributionWeights);
  const winner = winningHeadCandidate(tally, total, rules.headChangeThreshold);
  if (winner && (!group.headCharacterId || group.headCharacterId.toString() !== winner)) {
    await politicalGroupsCollection(db).updateOne(
      { _id: group._id },
      { $set: { headCharacterId: new ObjectId(winner), updatedAt: now } }
    );
    return { headChanged: true, winnerCharacterId: winner };
  }
  return { headChanged: false, winnerCharacterId: winner };
}

export async function leavePoliticalGroup(
  db: Db,
  character: Character,
  groupId: ObjectId
): Promise<{ left: boolean }> {
  const now = new Date();
  const group = await findPoliticalGroup(db, groupId);
  const memberships = politicalGroupMembershipsCollection(db);
  const existing = await memberships.findOne({ groupId: group._id, characterId: character._id });
  if (!existing) return { left: false };
  await memberships.deleteOne({ _id: existing._id });
  await Promise.all([
    politicalGroupContributionsCollection(db).deleteMany({
      groupId: group._id,
      contributorKind: "character",
      contributorId: character._id,
    }),
    politicalGroupHeadVotesCollection(db).deleteMany({
      groupId: group._id,
      $or: [
        { voterKind: "character", voterId: character._id },
        { candidateCharacterId: character._id },
      ],
    }),
  ]);
  if (!isSponsoredGroup(group.kind)) {
    let nextGroup = group;
    if (group.headCharacterId && group.headCharacterId.equals(character._id)) {
      await politicalGroupsCollection(db).updateOne(
        { _id: group._id },
        { $set: { headCharacterId: null, updatedAt: now } }
      );
      nextGroup = { ...group, headCharacterId: null };
    }
    await reconcileNonSponsoredHead(db, nextGroup, now);
  }
  return { left: true };
}

export async function setPoliticalGroupDisbursement(
  db: Db,
  character: Character,
  groupId: ObjectId,
  pct: number
): Promise<{ group: PoliticalGroup; disbursementPct: number }> {
  const group = await findPoliticalGroup(db, groupId);
  const rules = pacRulesForCountry(group.countryId);
  if (!rules.enabled) throw forbidden("Political groups are not enabled in this country.");
  if (!isPoliticalGroupHead(group, character._id)) {
    throw forbidden("Only the lobby head can set the disbursement slider.");
  }
  if (!Number.isFinite(pct)) throw badRequest("disbursementPct must be a finite number.");
  const disbursementPct = clampDisbursementPct(pct, rules.maxDisbursementPct);
  await politicalGroupsCollection(db).updateOne(
    { _id: group._id },
    { $set: { disbursementPct, updatedAt: new Date() } }
  );
  return { group: { ...group, disbursementPct }, disbursementPct };
}

export async function contributeToPoliticalGroup(
  db: Db,
  character: Character,
  groupId: ObjectId,
  input: ContributeInput
): Promise<{ group: PoliticalGroup; duplicate: boolean; amount: number }> {
  const now = new Date();
  const [time, group] = await Promise.all([getGameTime(), findPoliticalGroup(db, groupId)]);
  const [contributionLaw, pricing, countryLawLevers] = await Promise.all([
    loadCountryPacContributionLaw(db, group.countryId),
    loadPacPriceContext(db),
    loadCountryLawLevers(db, group.countryId),
  ]);
  const rules = pacRulesForCountry(group.countryId, countryLawLevers);
  if (!rules.enabled) throw forbidden("Political groups are not enabled in this country.");
  const fundingSource = input.fundingSource ?? "campaign";
  if (input.contributor === "character") {
    if (fundingSource === "personal" && !contributionLaw.allowPersonalPacContributions) {
      throw forbidden(
        "Personal-wealth contributions to political groups are prohibited under current national law."
      );
    }
    if (fundingSource === "campaign" && !contributionLaw.allowCampaignFundPacContributions) {
      throw forbidden(
        "Campaign-fund contributions to political groups are prohibited under current national law."
      );
    }
  } else if (!contributionLaw.allowCorporatePacContributions) {
    throw forbidden(
      "Corporate contributions to political groups are prohibited under current national law."
    );
  }
  const localPerAnchor = pacLocalPerAnchor(pricing, group.countryId);
  const minLocal = anchorToLocalAmount(contributionLaw.minContributionAnchor, localPerAnchor);
  const maxLocal = anchorToLocalAmount(contributionLaw.maxContributionAnchor, localPerAnchor);
  const cycleCapLocal =
    contributionLaw.perCycleContributionCapAnchor != null
      ? anchorToLocalAmount(contributionLaw.perCycleContributionCapAnchor, localPerAnchor)
      : null;
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw badRequest("Contribution amount must be a whole positive number.");
  }
  if (input.amount < minLocal || input.amount > maxLocal) {
    throw badRequest(
      `Contributions must be between ${minLocal} and ${maxLocal} in local currency.`
    );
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
        group: await findPoliticalGroup(db, group._id),
        duplicate: true,
        amount: input.amount,
      };
    }
  }
  const forex = await isForexEnabled();
  const homeCurrency = COUNTRY_CURRENCY_MAP[group.countryId as CountryId] ?? "USD";
  const fundsField =
    fundingSource === "personal"
      ? forex
        ? `currencyBalances.personal.${homeCurrency}`
        : "cashOnHand"
      : campaignFundsField(forex);
  const memberships = politicalGroupMembershipsCollection(db);
  const contributions = politicalGroupContributionsCollection(db);
  const ledger = politicalGroupLedgerCollection(db);

  const run = async (session?: ClientSession) => {
    const opts = session ? { session } : undefined;
    let contributorName = character.name;
    const contributorKind: "character" | "corporation" = input.contributor;
    let contributorId = character._id;
    if (input.contributor === "character") {
      if ((character.countryId ?? "US") !== group.countryId) {
        throw forbidden("You can only contribute to a political group in your own country.");
      }
      const member = await memberships.findOne(
        { groupId: group._id, characterId: character._id },
        opts
      );
      if (!member) throw forbidden("Join this political group before contributing as a player.");
    } else {
      if (!input.corporationId || !ObjectId.isValid(input.corporationId)) {
        throw badRequest("corporationId is required for a corporate contribution.");
      }
      contributorId = new ObjectId(input.corporationId);
    }

    if (cycleCapLocal != null) {
      const windowStart = Math.max(0, time.currentTurn - PAC_CONTRIBUTION_CYCLE_TURNS + 1);
      const recentEntries = await ledger
        .find(
          {
            countryId: group.countryId,
            type: "contribution",
            actorKind: contributorKind,
            actorId: contributorId,
            turn: { $gte: windowStart },
          },
          { ...opts, projection: { amount: 1 } }
        )
        .toArray();
      const cycleTotal = recentEntries.reduce((sum, entry) => sum + (entry.amount ?? 0), 0);
      const remaining = Math.max(0, cycleCapLocal - cycleTotal);
      if (input.amount > remaining) {
        throw badRequest(
          `Per-cycle contribution cap exceeded (${remaining} remaining of ${cycleCapLocal} legal limit).`
        );
      }
    }

    if (input.contributor === "character") {
      const fresh = await requireOwnCharacter(db, character._id, session);
      const coolingOffEnds = pacCoolingOffEndsTurn({
        coolingOffTurns: contributionLaw.coolingOffTurns,
        leftOfficeTurn: lastOfficeExitTurn(fresh),
        currentTurn: time.currentTurn,
      });
      if (coolingOffEnds !== null) {
        throw forbidden(
          `National law bars former officeholders from giving to political groups until turn ${coolingOffEnds}.`
        );
      }
      const barrier = getNewCharacterTransferBarrier(
        fresh,
        time.currentTurn,
        time.effectiveNow.getTime()
      );
      if (barrier.blocked) {
        throw forbidden(
          `New characters cannot contribute to political groups for their first ${NEW_CHARACTER_TRANSFER_BARRIER_TURNS} turns (${barrier.remainingTurns} remaining).`
        );
      }
      const available =
        fundingSource === "personal"
          ? forex
            ? (fresh.currencyBalances?.personal?.[homeCurrency] ?? 0)
            : (fresh.cashOnHand ?? 0)
          : localCampaignBalance(fresh, forex);
      if (available < input.amount) {
        throw conflict(
          fundingSource === "personal"
            ? "You do not have enough personal funds."
            : "You do not have enough campaign funds."
        );
      }
      const debit = await charactersCollection(db).updateOne(
        {
          _id: character._id,
          [fundsField]: { $gte: input.amount },
        },
        { $inc: { [fundsField]: -input.amount }, $set: { updatedAt: now } },
        opts
      );
      if (debit.modifiedCount === 0)
        throw conflict(
          fundingSource === "personal"
            ? "Your personal funds changed before the contribution."
            : "Your campaign funds changed before the contribution."
        );
    } else {
      const corp = await corporationsCollection(db).findOne({ _id: contributorId }, opts);
      if (!corp) throw notFound("Corporation not found");
      if (
        corp.countryOwnerId != null ||
        !isCeoActor(corp, {
          userId: character.userId?.toString() ?? "",
          activeCharacterId: character._id.toString(),
        })
      ) {
        throw forbidden("Only the corporation's player CEO can contribute on its behalf.");
      }
      if (corp.countryId !== group.countryId) {
        throw forbidden("Only domestic corporations may contribute to this group.");
      }
      if ((corp.liquidCapital ?? 0) < input.amount) {
        throw conflict("The corporation does not have enough liquid capital.");
      }
      const debit = await corporationsCollection(db).updateOne(
        {
          _id: corp._id,
          liquidCapital: { $gte: input.amount },
          primaryUnderwritingIncomingFunding: { $exists: false },
          bankUnderwritingFunding: { $exists: false },
          headquartersRelocationBondFunding: { $exists: false },
          ...corporateDiscretionaryCashGuard(),
        },
        { $inc: { liquidCapital: -input.amount }, $set: { updatedAt: now } },
        opts
      );
      if (debit.modifiedCount === 0)
        throw conflict("Corporation cash changed before the contribution.");
      contributorName = corp.name;
      contributorId = corp._id;
    }

    await contributions.updateOne(
      { groupId: group._id, contributorKind, contributorId },
      {
        $inc: { totalContributed: input.amount },
        $set: {
          contributorName,
          countryId: group.countryId,
          lastContributionTurn: time.currentTurn,
          lastContributionAt: now,
          updatedAt: now,
        },
        $setOnInsert: { _id: new ObjectId(), createdAt: now },
      },
      { ...opts, upsert: true }
    );
    await politicalGroupsCollection(db).updateOne(
      { _id: group._id },
      {
        $inc: { treasury: input.amount, unallocatedReceipts: input.amount },
        $set: { updatedAt: now },
      },
      opts
    );
    await ledger.insertOne(
      makePoliticalLedgerEntry({
        groupId: group._id,
        countryId: group.countryId,
        turn: time.currentTurn,
        createdAt: now,
        type: "contribution",
        direction: "credit",
        amount: input.amount,
        actorKind: contributorKind,
        actorId: contributorId,
        actorName: contributorName,
        idempotencyKey: scopedIdempotencyKey,
        memo:
          input.contributor === "character"
            ? fundingSource === "personal"
              ? "Personal wealth lobby contribution"
              : "Player lobby contribution"
            : "Corporate lobby contribution",
      }),
      opts
    );
    return { contributorKind, contributorId };
  };

  try {
    await runWithOptionalTransaction(run, () => run());
  } catch (error) {
    const code = (error as { code?: number } | undefined)?.code;
    if (input.idempotencyKey && code === 11000) {
      return {
        group: await findPoliticalGroup(db, group._id),
        duplicate: true,
        amount: input.amount,
      };
    }
    throw error;
  }
  const freshGroup = await findPoliticalGroup(db, group._id);
  if (!isSponsoredGroup(freshGroup.kind)) {
    await reconcileNonSponsoredHead(db, freshGroup, now);
  }
  return { group: await findPoliticalGroup(db, group._id), duplicate: false, amount: input.amount };
}

export async function castPoliticalGroupHeadVote(
  db: Db,
  character: Character,
  groupId: ObjectId,
  input: HeadVoteInput
): Promise<{
  group: PoliticalGroup;
  headChanged: boolean;
  winnerCharacterId: string | null;
}> {
  const now = new Date();
  const time = await getGameTime();
  const group = await findPoliticalGroup(db, groupId);
  const rules = pacRulesForCountry(group.countryId);
  if (!rules.enabled) throw forbidden("Political groups are not enabled in this country.");
  if (isSponsoredGroup(group.kind)) {
    throw forbidden(
      "Sponsored PAC leadership follows its sponsor and is not set by a member vote."
    );
  }
  if (!ObjectId.isValid(input.candidateCharacterId)) {
    throw badRequest("candidateCharacterId must be a valid character id.");
  }
  const candidateCharacterId = new ObjectId(input.candidateCharacterId);
  const memberships = politicalGroupMembershipsCollection(db);
  const candidateMember = await memberships.findOne({
    groupId: group._id,
    characterId: candidateCharacterId,
  });
  if (!candidateMember) throw badRequest("The candidate must be a player member of this group.");

  let voterKind: "character" | "corporation" = input.voter;
  let voterId = character._id;
  if (input.voter === "character") {
    const member = await memberships.findOne({ groupId: group._id, characterId: character._id });
    if (!member) throw forbidden("Only group members may vote for the lobby head.");
    const contribution = await politicalGroupContributionsCollection(db).findOne({
      groupId: group._id,
      contributorKind: "character",
      contributorId: character._id,
    });
    if (!contribution || contribution.totalContributed <= 0) {
      throw forbidden(
        "Contribute campaign funds to this group before voting for the lobby head; voting power is weighted by contributions."
      );
    }
  } else {
    if (!input.corporationId || !ObjectId.isValid(input.corporationId)) {
      throw badRequest("corporationId is required for a corporate vote.");
    }
    const corp = await corporationsCollection(db).findOne({
      _id: new ObjectId(input.corporationId),
    });
    if (!corp) throw notFound("Corporation not found");
    if (
      corp.countryOwnerId != null ||
      !isCeoActor(corp, {
        userId: character.userId?.toString() ?? "",
        activeCharacterId: character._id.toString(),
      })
    ) {
      throw forbidden("Only the corporation's player CEO can vote on its behalf.");
    }
    if (corp.countryId !== group.countryId) {
      throw forbidden("Only domestic corporations may vote in this group.");
    }
    const contribution = await politicalGroupContributionsCollection(db).findOne({
      groupId: group._id,
      contributorKind: "corporation",
      contributorId: corp._id,
    });
    if (!contribution || contribution.totalContributed <= 0) {
      throw forbidden("Only contributors may vote for the lobby head.");
    }
    voterKind = "corporation";
    voterId = corp._id;
  }

  await politicalGroupHeadVotesCollection(db).updateOne(
    { groupId: group._id, voterKind, voterId },
    {
      $set: {
        countryId: group.countryId,
        candidateCharacterId,
        updatedTurn: time.currentTurn,
        updatedAt: now,
      },
      $setOnInsert: { _id: new ObjectId(), groupId: group._id, voterKind, voterId },
    },
    { upsert: true }
  );

  const { headChanged, winnerCharacterId } = await reconcileNonSponsoredHead(db, group, now);
  const updated = await findPoliticalGroup(db, group._id);
  return { group: updated, headChanged, winnerCharacterId };
}

export function contributionWeightsForGroup(
  entries: readonly {
    contributorKind: "character" | "corporation";
    contributorId: ObjectId;
    totalContributed: number;
  }[]
): ContributionWeight[] {
  return entries.map((entry) => ({
    contributorKind: entry.contributorKind,
    contributorId: entry.contributorId.toString(),
    totalContributed: entry.totalContributed,
  }));
}

export function previewDisbursement(
  group: PoliticalGroup,
  contributions: readonly ContributionWeight[],
  lawLevers?: Partial<LawLevers> | null
): { pool: number; payouts: ReturnType<typeof distributeProRata> } {
  const rules = pacRulesForCountry(group.countryId, lawLevers);
  const eligible = eligiblePlayerContributions(contributions).map((entry) => ({
    id: entry.contributorId,
    weight: entry.totalContributed,
  }));
  const pool = Math.round(
    Math.max(0, group.unallocatedReceipts) *
      clampDisbursementPct(group.disbursementPct, rules.maxDisbursementPct)
  );
  return { pool, payouts: distributeProRata(pool, eligible) };
}

export function votingSharesForContributions(
  entries: Parameters<typeof contributionWeightsForGroup>[0]
) {
  return votingPowerShares(contributionWeightsForGroup(entries));
}
