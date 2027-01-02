import { ObjectId, type Db } from "mongodb";
import type {
  Coalition,
  CoalitionPriority,
  CoalitionPriorityVoteEntry,
} from "@/lib/db/types/coalition";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import { getGameState } from "@/lib/gameState";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import { committeeProposalsCollection } from "@/lib/db/repositories/committeeProposals";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { escapeRegex } from "@/lib/utils/escapeRegex";
import { castVote } from "@/lib/parties/proposals";
import { admitPartyToCoalition } from "@/lib/coalitions/admitParty";
import {
  MAX_ACTIVE_COALITION_PRIORITIES,
  COALITION_POLICY_THEME_OPTIONS,
  shouldActivatePriority,
  shouldRejectPriority,
  upsertCoalitionPriorityVote,
} from "@/lib/coalitions/priorities";
import {
  CARETAKER_COALITION_COOLDOWN_TURNS,
  CARETAKER_COALITION_WINDOW_TURNS,
  caretakerChairNppId,
  caretakerCoalitionCooldownElapsed,
  caretakerCoalitionWindowOpen,
  chooseCaretakerInviteResponse,
  chooseCaretakerPriorityVote,
  chooseCaretakerProposalVote,
  isAlignedForCoalition,
  isCaretakerChairActive,
  pickCaretakerCoalitionPartner,
  preferredPolicyThemeKey,
} from "@/lib/parties/caretakerChair";

const MS_PER_TURN = 60 * 60 * 1000; // one turn is one hour of game time

type PartyDoc = WithIdDoc<PoliticalParty>;
type NppDoc = WithIdDoc<NPP>;
type CoalitionDoc = WithIdDoc<Coalition>;
type ProposalDoc = WithIdDoc<CommitteeProposal>;
type WithIdDoc<T> = T & { _id: ObjectId };

export interface CaretakerChairSweepResult {
  seated: number;
  cleared: number;
  proposalVotesCast: number;
  inviteResponses: number;
  priorityVotesCast: number;
  disbandVotesCast: number;
  coalitionsCreated: number;
}

function positionsOf(party: Pick<PoliticalParty, "economicPosition" | "socialPosition">) {
  return { economic: party.economicPosition, social: party.socialPosition };
}

function nppPositions(npp: Pick<NPP, "policies">) {
  return { economic: npp.policies?.economic ?? 0, social: npp.policies?.social ?? 0 };
}

function pickCaretakerNpp(candidates: readonly NppDoc[]): NppDoc | null {
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => {
    const seatDiff = Number(Boolean(b.currentOffice)) - Number(Boolean(a.currentOffice));
    if (seatDiff !== 0) return seatDiff;
    const influenceDiff = (b.politicalInfluence ?? 0) - (a.politicalInfluence ?? 0);
    if (influenceDiff !== 0) return influenceDiff;
    return a._id.toString().localeCompare(b._id.toString());
  })[0];
}

async function uniqueCoalitionName(db: Db, countryId: string, base: string): Promise<string> {
  for (let i = 1; i <= 25; i += 1) {
    const name = i === 1 ? base : `${base} ${i}`;
    const existing = await coalitionsCollection(db).findOne(
      { countryId, name: { $regex: new RegExp(`^${escapeRegex(name)}$`, "i") } },
      { projection: { _id: 1 } }
    );
    if (!existing) return name;
  }
  return `${base} ${Date.now()}`;
}

function coalitionAbbreviation(party: PoliticalParty): string {
  const cleaned = (party.abbreviation || party.name || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 7);
  return `${cleaned || "COAL"}AL`.slice(0, 10);
}

function buildStarterPriority(
  party: PoliticalParty,
  nppId: ObjectId,
  now: Date
): CoalitionPriority {
  const themeKey = preferredPolicyThemeKey(positionsOf(party));
  const option = COALITION_POLICY_THEME_OPTIONS.find((entry) => entry.key === themeKey);
  const label = option?.label ?? "Anti-corruption";
  return {
    id: new ObjectId().toHexString(),
    type: "policy_theme",
    visibility: "public",
    status: "active",
    stance: "support",
    title: `Back ${label}`,
    description: `The coalition stands for ${label.toLowerCase()}.`,
    policyThemeKey: themeKey,
    votes: [
      {
        partyId: party._id,
        chairCharacterId: nppId,
        vote: "support",
        votedAt: now,
      },
    ],
    createdBy: nppId,
    createdAt: now,
    updatedAt: now,
    activatedAt: now,
  };
}

/**
 * One per-turn caretaker sweep, run after chair elections and committee
 * proposal expiry for the turn.
 *
 * 1. Clears stale caretaker seats when a human chair or vice-chair is seated.
 * 2. Seats an existing NPP as caretaker for each party with no chair.
 * 3. Phase 1: votes open proposals, answers coalition invitations, votes on
 *    coalition priorities and disband votes.
 * 4. Phase 2: inside a short post-election window, may start a coalition with
 *    the closest aligned, human-chaired partner.
 *
 * Cheap by construction: only chairless parties, their sitting NPPs and
 * coalitions in their countries are read. All choices are deterministic.
 */
export async function processCaretakerPartyChairs(
  db: Db,
  currentTurn: number,
  now = new Date()
): Promise<CaretakerChairSweepResult> {
  const result: CaretakerChairSweepResult = {
    seated: 0,
    cleared: 0,
    proposalVotesCast: 0,
    inviteResponses: 0,
    priorityVotesCast: 0,
    disbandVotesCast: 0,
    coalitionsCreated: 0,
  };

  const gameState = await getGameState(db);
  if (gameState?.nppCaretakerPartyChairsEnabled === false) return result;

  const partiesCol = politicalPartiesCollection(db);

  // 1. A human seat takes precedence: clear any caretaker immediately.
  const cleared = await partiesCol.updateMany(
    {
      "caretakerChair.nppId": { $exists: true },
      $or: [{ chairId: { $ne: null } }, { viceChairId: { $ne: null } }],
    },
    { $unset: { caretakerChair: "" } }
  );
  result.cleared = cleared.modifiedCount ?? 0;

  // 2. Seat a caretaker for each chairless, active party that has an NPP.
  const allChairless = (await partiesCol
    .find({ chairId: null, viceChairId: null, isDefunct: { $ne: true } })
    .toArray()) as PartyDoc[];
  if (allChairless.length === 0) return result;

  // Only countries where NPP autonomy has reached v1 get caretaker chairs.
  const eligibleCountries = new Set<string>();
  for (const countryId of new Set(allChairless.map((party) => party.countryId))) {
    if (await nppAutonomyAtLeast(db, countryId, "v1")) eligibleCountries.add(countryId);
  }
  const chairless = allChairless.filter((party) => eligibleCountries.has(party.countryId));
  if (chairless.length === 0) return result;

  const seatPairs: Array<{ countryId: string; party: string }> = [];
  const pairSeen = new Set<string>();
  for (const party of chairless) {
    const key = `${party.countryId}:${party.sequentialId}`;
    if (pairSeen.has(key)) continue;
    pairSeen.add(key);
    seatPairs.push({ countryId: party.countryId, party: String(party.sequentialId) });
  }

  const nppDocs = (await nppsCollection(db)
    .find(
      { retiredAt: null, $or: seatPairs },
      {
        projection: {
          _id: 1,
          countryId: 1,
          party: 1,
          name: 1,
          policies: 1,
          currentOffice: 1,
          politicalInfluence: 1,
        },
      }
    )
    .toArray()) as NppDoc[];

  const nppsByKey = new Map<string, NppDoc[]>();
  const nppsById = new Map<string, NppDoc>();
  for (const npp of nppDocs) {
    const key = `${npp.countryId}:${npp.party}`;
    const list = nppsByKey.get(key);
    if (list) list.push(npp);
    else nppsByKey.set(key, [npp]);
    nppsById.set(npp._id.toString(), npp);
  }

  for (const party of chairless) {
    const key = `${party.countryId}:${party.sequentialId}`;
    if (party.caretakerChair?.nppId) {
      const current = nppsById.get(party.caretakerChair.nppId.toString());
      if (current && current.party === String(party.sequentialId)) continue;
      // The seated NPP retired or left this party: drop the stale seat and
      // fall through to pick a current sitting member, if there is one.
      await partiesCol.updateOne(
        { _id: party._id, "caretakerChair.nppId": party.caretakerChair.nppId },
        { $unset: { caretakerChair: "" } }
      );
      party.caretakerChair = null;
      result.cleared += 1;
    }
    const pick = pickCaretakerNpp(nppsByKey.get(key) ?? []);
    if (!pick) continue;
    const seated = await partiesCol.updateOne(
      {
        _id: party._id,
        chairId: null,
        viceChairId: null,
        $or: [{ caretakerChair: { $exists: false } }, { caretakerChair: null }],
      },
      { $set: { caretakerChair: { nppId: pick._id, sinceTurn: currentTurn } } }
    );
    if (seated.modifiedCount > 0) {
      party.caretakerChair = { nppId: pick._id, sinceTurn: currentTurn };
      result.seated += 1;
    }
  }

  const caretakerCountryIds = Array.from(
    new Set(chairless.filter(isCaretakerChairActive).map((p) => p.countryId))
  );
  if (caretakerCountryIds.length === 0) return result;

  // Everything below reads complete country snapshots (party counts are small).
  const countryParties = (await partiesCol
    .find({ countryId: { $in: caretakerCountryIds } })
    .toArray()) as PartyDoc[];
  const partiesById = new Map(countryParties.map((p) => [p._id.toString(), p]));
  const activeCaretakers = countryParties.filter(isCaretakerChairActive);
  if (activeCaretakers.length === 0) return result;

  const coalitions = (await coalitionsCollection(db)
    .find({ countryId: { $in: caretakerCountryIds } })
    .toArray()) as CoalitionDoc[];

  const activePartyIds = activeCaretakers.map((p) => p._id);
  const openProposals = (await committeeProposalsCollection(db)
    .find({
      status: "open",
      $or: [
        { partyId: { $in: activePartyIds } },
        { type: "merge", "merge.targetPartyId": { $in: activePartyIds } },
      ],
    })
    .toArray()) as ProposalDoc[];

  // Latest resolved national election turn per country, for the Phase 2 window.
  const latestResolvedTurnByCountry = new Map<string, number>();
  const windowCutoffTurn = currentTurn - CARETAKER_COALITION_WINDOW_TURNS;
  const windowCutoffDate = new Date(now.getTime() - CARETAKER_COALITION_WINDOW_TURNS * MS_PER_TURN);
  const recentElections = (await electionsCollection(db)
    .find({
      countryId: { $in: caretakerCountryIds },
      status: "resolved",
      $or: [
        { endTurn: { $gte: windowCutoffTurn, $lte: currentTurn } },
        { endTurn: { $exists: false }, endTime: { $gte: windowCutoffDate, $lte: now } },
      ],
    })
    .toArray()) as Array<{ countryId: string; endTurn?: number | null; endTime?: Date | null }>;
  for (const election of recentElections) {
    const turn = typeof election.endTurn === "number" ? election.endTurn : currentTurn;
    const previous = latestResolvedTurnByCountry.get(election.countryId);
    if (previous == null || turn > previous)
      latestResolvedTurnByCountry.set(election.countryId, turn);
  }

  const nppById = new Map(nppDocs.map((n) => [n._id.toString(), n]));

  for (const party of activeCaretakers) {
    const nppId = caretakerChairNppId(party);
    if (!nppId) continue;
    const partyKey = party._id.toString();
    const npp = nppById.get(nppId.toString());

    // ---- Phase 1a: vote on open proposals -------------------------------
    for (const proposal of openProposals) {
      let side: "proposing" | "target" | null = null;
      if (proposal.partyId.toString() === partyKey) side = "proposing";
      else if (
        proposal.type === "merge" &&
        proposal.merge &&
        proposal.merge.targetPartyId.toString() === partyKey
      ) {
        side = "target";
      }
      if (!side) continue;
      const votes = side === "proposing" ? proposal.proposingVotes : proposal.targetVotes;
      if (!votes) continue;
      if (votes.some((v) => v.voterId.toString() === nppId.toString())) continue;
      let targetParty: PartyDoc | undefined;
      if (proposal.type === "merge" && proposal.merge) {
        const otherId = side === "proposing" ? proposal.merge.targetPartyId : proposal.partyId;
        targetParty = partiesById.get(otherId.toString());
      }
      const decision = chooseCaretakerProposalVote(
        {
          ...positionsOf(party),
          isDefault: party.isDefault,
          renewalOrigin: party.renewalOrigin,
        },
        proposal,
        npp ? nppPositions(npp) : positionsOf(party),
        {
          targetParty: targetParty
            ? {
                ...positionsOf(targetParty),
                isDefault: targetParty.isDefault,
                renewalOrigin: targetParty.renewalOrigin,
                chairId: targetParty.chairId,
              }
            : undefined,
        }
      );
      if (!decision) continue;
      const updated = await castVote(db, proposal._id, nppId, decision, side, currentTurn);
      if (updated) {
        result.proposalVotesCast += 1;
        // Keep local copies coherent if a later party in this sweep reads the same proposal.
        const bucket = side === "proposing" ? updated.proposingVotes : updated.targetVotes;
        if (side === "proposing") proposal.proposingVotes = bucket;
        else proposal.targetVotes = bucket;
        proposal.status = updated.status;
      }
    }

    // ---- Phase 1b: coalition invitations, priority votes, disband votes --
    let coalition = party.coalitionId
      ? coalitions.find((c) => c._id.toString() === party.coalitionId!.toString())
      : undefined;

    if (!coalition) {
      const invites = coalitions.filter(
        (c) =>
          !c.members.some((m) => m.partyId.toString() === partyKey) &&
          c.pendingInvites.some((inv) => inv.partyId.toString() === partyKey)
      );
      for (const candidate of invites) {
        const canStillJoin = !party.coalitionId && !coalition;
        const leadParty = partiesById.get(candidate.chairPartyId.toString());
        const decision =
          canStillJoin && leadParty
            ? chooseCaretakerInviteResponse(positionsOf(party), positionsOf(leadParty))
            : "decline";
        if (decision === "accept") {
          const admitted = await admitPartyToCoalition(db, candidate, party, "pendingInvites", now);
          if (admitted) {
            candidate.pendingInvites = candidate.pendingInvites.filter(
              (inv) => inv.partyId.toString() !== partyKey
            );
            candidate.members.push({
              partyId: party._id,
              partySequentialId: party.sequentialId,
              joinedAt: now,
            });
            party.coalitionId = candidate._id;
            coalition = candidate;
            result.inviteResponses += 1;
            await partiesCol.updateOne(
              { _id: party._id, "caretakerChair.nppId": nppId },
              { $set: { "caretakerChair.lastCoalitionChangeTurn": currentTurn } }
            );
            if (party.caretakerChair) party.caretakerChair.lastCoalitionChangeTurn = currentTurn;
            continue;
          }
        }
        await coalitionsCollection(db).updateOne(
          { _id: candidate._id },
          { $pull: { pendingInvites: { partyId: party._id } } }
        );
        candidate.pendingInvites = candidate.pendingInvites.filter(
          (inv) => inv.partyId.toString() !== partyKey
        );
        result.inviteResponses += 1;
      }
    }

    if (coalition && coalition.members.some((m) => m.partyId.toString() === partyKey)) {
      // Priority votes
      const priorities = (coalition.priorities ?? []).map((priority) => ({
        ...priority,
        votes: priority.votes.map((vote) => ({ ...vote })),
      })) as CoalitionPriority[];
      let prioritiesChanged = false;
      for (const priority of priorities) {
        if (priority.status !== "proposed" && priority.status !== "active") continue;
        if (priority.votes.some((v) => v.partyId.toString() === partyKey)) continue;
        const decision = chooseCaretakerPriorityVote(positionsOf(party), priority);
        const entry: CoalitionPriorityVoteEntry = {
          partyId: party._id,
          chairCharacterId: nppId,
          vote: decision,
          votedAt: now,
        };
        priority.votes = upsertCoalitionPriorityVote(priority.votes, entry);
        priority.updatedAt = now;
        const otherActiveCount = priorities.filter(
          (other) => other !== priority && other.status === "active"
        ).length;
        if (shouldActivatePriority(priority, coalition.members.length)) {
          if (otherActiveCount < MAX_ACTIVE_COALITION_PRIORITIES) {
            priority.status = "active";
            priority.activatedAt = priority.activatedAt ?? now;
          }
        } else if (shouldRejectPriority(priority, coalition.members.length)) {
          priority.status = "rejected";
          priority.resolvedAt = now;
          priority.resolvedBy = nppId;
        }
        prioritiesChanged = true;
        result.priorityVotesCast += 1;
      }
      if (prioritiesChanged) {
        await coalitionsCollection(db).updateOne(
          { _id: coalition._id },
          { $set: { priorities, updatedAt: now } }
        );
        coalition.priorities = priorities;
        coalition.updatedAt = now;
      }

      // Disband votes: a caretaker keeps a coalition together and votes no.
      if (
        coalition.disbandVote &&
        !coalition.disbandVote.votes.some((v) => v.partyId.toString() === partyKey)
      ) {
        const entry = {
          partyId: party._id,
          characterId: nppId,
          vote: "no" as const,
          votedAt: now,
        };
        const pushed = await coalitionsCollection(db).updateOne(
          {
            _id: coalition._id,
            disbandVote: { $ne: null },
            "disbandVote.votes.partyId": { $ne: party._id },
          },
          { $push: { "disbandVote.votes": entry }, $set: { updatedAt: now } }
        );
        if (pushed.modifiedCount > 0) {
          coalition.disbandVote.votes.push(entry);
          result.disbandVotesCast += 1;
        }
      }
    }

    // ---- Phase 2: start a coalition in the post-election window ----------
    const isInCoalition =
      party.coalitionId != null &&
      coalitions.some(
        (c) =>
          c._id.toString() === party.coalitionId!.toString() &&
          c.members.some((m) => m.partyId.toString() === partyKey)
      );
    if (isInCoalition) continue;
    if (
      !caretakerCoalitionWindowOpen(latestResolvedTurnByCountry.get(party.countryId), currentTurn)
    )
      continue;
    if (
      !caretakerCoalitionCooldownElapsed(
        party.caretakerChair?.lastCoalitionChangeTurn ?? null,
        currentTurn
      )
    ) {
      continue;
    }
    const partyNpps = nppsByKey.get(`${party.countryId}:${party.sequentialId}`) ?? [];
    if (!partyNpps.some((n) => Boolean(n.currentOffice))) continue;

    const recentCaretakerCoalition = await coalitionsCollection(db).findOne({
      countryId: party.countryId,
      caretakerCreatedByNppId: { $exists: true },
      createdAt: {
        $gte: new Date(now.getTime() - CARETAKER_COALITION_COOLDOWN_TURNS * MS_PER_TURN),
      },
    });
    if (recentCaretakerCoalition) continue;

    const partnerPool = countryParties.filter(
      (other) =>
        other._id.toString() !== partyKey &&
        !other.isDefunct &&
        other.coalitionId == null &&
        isAlignedForCoalition(positionsOf(party), positionsOf(other))
    );
    const partner = pickCaretakerCoalitionPartner(
      positionsOf(party),
      partnerPool.map((other) => ({
        party: other,
        ...positionsOf(other),
        chairId: other.chairId,
        viceChairId: other.viceChairId,
      }))
    )?.party;
    if (!partner) continue;

    const newCoalitionId = new ObjectId();
    const reservedParty = await partiesCol.findOneAndUpdate(
      {
        _id: party._id,
        chairId: null,
        viceChairId: null,
        "caretakerChair.nppId": nppId,
        $or: [{ coalitionId: null }, { coalitionId: { $exists: false } }],
      },
      {
        $set: {
          coalitionId: newCoalitionId,
          "caretakerChair.lastCoalitionChangeTurn": currentTurn,
          updatedAt: now,
        },
      },
      { returnDocument: "after" }
    );
    if (!reservedParty) continue;

    let inserted = false;
    try {
      const sequentialId = await getNextSequentialId(db, "coalition", party.countryId);
      const baseName = `${party.name.slice(0, 45)} Alliance`;
      const name = await uniqueCoalitionName(db, party.countryId, baseName);
      const priority = buildStarterPriority(party, nppId, now);
      const newCoalition: Coalition = {
        _id: newCoalitionId,
        sequentialId,
        countryId: party.countryId,
        name,
        abbreviation: coalitionAbbreviation(party),
        color: party.color,
        chairPartyId: party._id,
        chairCharacterId: null,
        members: [
          {
            partyId: party._id,
            partySequentialId: party.sequentialId,
            joinedAt: now,
          },
        ],
        pendingInvites: [
          {
            partyId: partner._id,
            invitedBy: nppId,
            invitedAt: now,
          },
        ],
        joinRequests: [],
        disbandVote: null,
        priorities: [priority],
        createdBy: nppId,
        caretakerCreatedByNppId: nppId,
        createdAt: now,
        updatedAt: now,
      } as Coalition;
      await coalitionsCollection(db).insertOne(newCoalition);
      inserted = true;
      party.coalitionId = newCoalitionId;
      party.caretakerChair = {
        nppId,
        sinceTurn: party.caretakerChair?.sinceTurn ?? currentTurn,
        lastCoalitionChangeTurn: currentTurn,
      };
      coalitions.push(newCoalition as CoalitionDoc);
      result.coalitionsCreated += 1;
    } finally {
      if (!inserted) {
        await partiesCol.updateOne(
          { _id: party._id, coalitionId: newCoalitionId },
          { $set: { coalitionId: null, updatedAt: now } }
        );
      }
    }
  }

  return result;
}
