/**
 * GET  /api/admin/leadership-elections — list leadership elections by type
 * POST /api/admin/leadership-elections — force pass/fail/cancel on elections
 */
import { NextResponse } from "next/server";
import { ObjectId, type Collection } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { parseJsonBody } from "@/lib/api/validate";
import { conflict, handleRouteError, errorResponse } from "@/lib/api/errors";
import { markCongressLeadershipHeld } from "@/lib/wiki/markCongressLeadership";
import { z } from "zod";
import type {
  HouseLeadershipNomination,
  SenateLeadershipNomination,
  CongressLeader,
  SpeakerNomination,
  HouseLeadershipElectionRole,
  SenateLeadershipElectionRole,
} from "@/lib/db/types/leadership";
import type { NoConfidenceVote } from "@/lib/db/types/governmentFormation";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import type { Document } from "mongodb";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { ukCabinetCooldownsCollection } from "@/lib/db/repositories/ukCabinetCooldowns";
import { speakerElectionsCollection } from "@/lib/db/repositories/speakerElections";
import { speakerNominationsCollection } from "@/lib/db/repositories/speakerNominations";
import { houseLeadershipNominationsCollection } from "@/lib/db/repositories/houseLeadershipNominations";
import { senateLeadershipNominationsCollection } from "@/lib/db/repositories/senateLeadershipNominations";
import { houseLeadershipElectionsCollection } from "@/lib/db/repositories/houseLeadershipElections";
import { senateLeadershipElectionsCollection } from "@/lib/db/repositories/senateLeadershipElections";
import { noConfidenceVotesCollection } from "@/lib/db/repositories/noConfidenceVotes";
import { confidenceVotesCollection } from "@/lib/db/repositories/confidenceVotes";

import {
  HOUSE_ELECTION_ROLE_TO_LEADER,
  SENATE_ELECTION_ROLE_TO_LEADER,
} from "@/lib/congress/leadership/electionRoleMap";
import { withSessionDb } from "@/lib/db/sessionDb";

const ELECTION_TYPES = [
  "speaker",
  "house_leadership",
  "senate_leadership",
  "confidence_vote",
  "no_confidence_vote",
] as const;

type ElectionType = (typeof ELECTION_TYPES)[number];

const SPEAKER_ROLE_LABEL = "Speaker of the House";

const HOUSE_ROLE_LABELS: Record<string, string> = {
  majority_leader: "Majority Leader",
  minority_leader: "Minority Leader",
};

const SENATE_ROLE_LABELS: Record<string, string> = {
  pro_tempore: "President Pro Tempore",
  majority_leader: "Majority Leader",
  minority_leader: "Minority Leader",
};

// ---------------------------------------------------------------------------
// GET
// ---------------------------------------------------------------------------

async function getSpeakerElections(db: Awaited<ReturnType<typeof getDb>>) {
  const election = await speakerElectionsCollection(db).findOne({ _id: "current" });
  if (!election) return { elections: [] };

  const nominations = await speakerNominationsCollection(db).find({}).toArray();

  return {
    elections: [
      {
        id: "current",
        role: "speaker",
        roleLabel: SPEAKER_ROLE_LABEL,
        status: election.status,
        startedAt: election.startedAt?.toISOString() ?? null,
        endsAt: election.endsAt?.toISOString() ?? null,
        candidates: nominations.map((n) => ({
          id: n._id.toString(),
          name: n.nomineeName,
          party: n.nomineeParty ?? null,
          status: n.status,
          votesFor: n.votesFor,
          votesAgainst: n.votesAgainst,
        })),
      },
    ],
  };
}

async function getHouseLeadershipElections(db: Awaited<ReturnType<typeof getDb>>) {
  const elections = await houseLeadershipElectionsCollection(db).find({}).toArray();

  const nominations = await houseLeadershipNominationsCollection(db).find({}).toArray();

  const nomsByRole = new Map<string, HouseLeadershipNomination[]>();
  for (const n of nominations) {
    const arr = nomsByRole.get(n.role) ?? [];
    arr.push(n);
    nomsByRole.set(n.role, arr);
  }

  return {
    elections: elections.map((e) => ({
      id: e._id,
      role: e._id,
      roleLabel: HOUSE_ROLE_LABELS[e._id] ?? e._id,
      status: e.status,
      startedAt: e.startedAt?.toISOString() ?? null,
      endsAt: e.endsAt?.toISOString() ?? null,
      candidates: (nomsByRole.get(e._id) ?? []).map((n) => ({
        id: n._id.toString(),
        name: n.nomineeName,
        party: n.nomineeParty ?? null,
        status: n.status,
        votesFor: n.votesFor,
        votesAgainst: n.votesAgainst,
      })),
    })),
  };
}

async function getSenateLeadershipElections(db: Awaited<ReturnType<typeof getDb>>) {
  const elections = await senateLeadershipElectionsCollection(db).find({}).toArray();

  const nominations = await senateLeadershipNominationsCollection(db).find({}).toArray();

  const nomsByRole = new Map<string, SenateLeadershipNomination[]>();
  for (const n of nominations) {
    const arr = nomsByRole.get(n.role) ?? [];
    arr.push(n);
    nomsByRole.set(n.role, arr);
  }

  return {
    elections: elections.map((e) => ({
      id: e._id,
      role: e._id,
      roleLabel: SENATE_ROLE_LABELS[e._id] ?? e._id,
      status: e.status,
      startedAt: e.startedAt?.toISOString() ?? null,
      endsAt: e.endsAt?.toISOString() ?? null,
      candidates: (nomsByRole.get(e._id) ?? []).map((n) => ({
        id: n._id.toString(),
        name: n.nomineeName,
        party: n.nomineeParty ?? null,
        status: n.status,
        votesFor: n.votesFor,
        votesAgainst: n.votesAgainst,
      })),
    })),
  };
}

async function getConfidenceVotes(db: Awaited<ReturnType<typeof getDb>>) {
  const votes = await confidenceVotesCollection(db)
    .find({ countryId: "UK" as const })
    .sort({ openedAt: -1 })
    .toArray();

  // Resolve nominee names
  const charIds = votes.map((v) => v.nominatedCharacterId);
  const characters =
    charIds.length > 0
      ? await charactersCollection(db)
          .find({ _id: { $in: charIds } })
          .project({ _id: 1, name: 1 })
          .toArray()
      : [];
  const charMap = new Map(characters.map((c) => [c._id.toString(), c.name]));

  return {
    votes: votes.map((v) => ({
      id: v._id.toString(),
      nominatedCharacterId: v.nominatedCharacterId.toString(),
      nomineeName: charMap.get(v.nominatedCharacterId.toString()) ?? "Unknown",
      party: v.party,
      votesFor: v.votesFor,
      votesAgainst: v.votesAgainst,
      status: v.status,
      openedAt: v.openedAt?.toISOString() ?? null,
      closesAt: v.closesAt?.toISOString() ?? null,
      closedAt: v.closedAt?.toISOString() ?? null,
    })),
  };
}

async function getNoConfidenceVotes(db: Awaited<ReturnType<typeof getDb>>) {
  const votes = await noConfidenceVotesCollection<NoConfidenceVote>(db)
    .find({})
    .sort({ openedAt: -1 })
    .toArray();

  return {
    votes: votes.map((v) => ({
      id: v._id.toString(),
      pmCharacterId: v.targetPmCharacterId?.toString() ?? null,
      pmNppId: v.targetPmNppId?.toString() ?? null,
      pmName: v.targetPmName,
      proposedBy: v.proposedByName,
      votesFor: v.votesFor,
      votesAgainst: v.votesAgainst,
      status: v.status,
      openedAt: v.openedAt?.toISOString() ?? null,
      closesAt: v.closesAt?.toISOString() ?? null,
      closedAt: v.closedAt?.toISOString() ?? null,
    })),
  };
}

export async function GET(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(request.url);
    const type = searchParams.get("type") as ElectionType | null;

    if (!type || !ELECTION_TYPES.includes(type)) {
      return errorResponse(
        400,
        `Missing or invalid "type" param. Must be one of: ${ELECTION_TYPES.join(", ")}`
      );
    }

    const db = await getDb();

    switch (type) {
      case "speaker":
        return NextResponse.json(await getSpeakerElections(db));
      case "house_leadership":
        return NextResponse.json(await getHouseLeadershipElections(db));
      case "senate_leadership":
        return NextResponse.json(await getSenateLeadershipElections(db));
      case "confidence_vote":
        return NextResponse.json(await getConfidenceVotes(db));
      case "no_confidence_vote":
        return NextResponse.json(await getNoConfidenceVotes(db));
    }
  } catch (error) {
    return handleRouteError(error);
  }
}

// ---------------------------------------------------------------------------
// POST
// ---------------------------------------------------------------------------

const actionSchema = z.object({
  type: z.enum([
    "speaker",
    "house_leadership",
    "senate_leadership",
    "confidence_vote",
    "no_confidence_vote",
  ]),
  action: z.enum(["pass", "fail", "cancel"]),
  electionId: z.string(),
  winnerId: z.string().optional(),
  role: z.string().optional(),
});

type LeadershipElectionRow = {
  _id: string;
  status: "voting" | "closed" | "cancelled";
  startedAt: Date;
  updatedAt: Date;
};
type LeadershipNominationRow = SpeakerNomination & { role?: string };

async function handleUSPass(
  db: Awaited<ReturnType<typeof getDb>>,
  type: ElectionType,
  electionId: string,
  winnerId: string,
  role: string | undefined
) {
  let congressRole: CongressLeader["role"];
  let roleLabel: string;
  if (type === "speaker") {
    if (electionId !== "current" || (role !== undefined && role !== "speaker")) {
      return errorResponse(400, "Invalid Speaker election");
    }
    congressRole = "speaker_of_the_house";
    roleLabel = SPEAKER_ROLE_LABEL;
  } else {
    const isHouse = type === "house_leadership";
    const roles = isHouse ? HOUSE_ELECTION_ROLE_TO_LEADER : SENATE_ELECTION_ROLE_TO_LEADER;
    if (role !== electionId || !Object.hasOwn(roles, electionId)) {
      return errorResponse(400, "Election ID must match a valid leadership role");
    }
    congressRole = isHouse
      ? HOUSE_ELECTION_ROLE_TO_LEADER[electionId as HouseLeadershipElectionRole]
      : SENATE_ELECTION_ROLE_TO_LEADER[electionId as SenateLeadershipElectionRole];
    roleLabel = (isHouse ? HOUSE_ROLE_LABELS[role] : SENATE_ROLE_LABELS[role]) ?? role;
  }
  if (!ObjectId.isValid(winnerId)) return errorResponse(400, "Invalid winner nomination ID");

  const now = new Date();
  const winnerObjectId = new ObjectId(winnerId);
  const nominationRole = type === "speaker" ? {} : { role: electionId };

  const winner = await withSessionDb(db, async (transactionDb) => {
    const [elections, nominations] =
      type === "speaker"
        ? [
            speakerElectionsCollection<LeadershipElectionRow>(transactionDb),
            speakerNominationsCollection<LeadershipNominationRow>(transactionDb),
          ]
        : type === "house_leadership"
          ? [
              houseLeadershipElectionsCollection<LeadershipElectionRow>(transactionDb),
              houseLeadershipNominationsCollection<LeadershipNominationRow>(transactionDb),
            ]
          : [
              senateLeadershipElectionsCollection<LeadershipElectionRow>(transactionDb),
              senateLeadershipNominationsCollection<LeadershipNominationRow>(transactionDb),
            ];
    const election = await elections.findOne({ _id: electionId, status: "voting" });
    if (!(election?.startedAt instanceof Date) || !Number.isFinite(election.startedAt.getTime())) {
      throw conflict("This leadership election is no longer open");
    }

    // Leadership election keys are reused. Only nominations from this ballot may be resolved.
    const liveNominations = {
      ...nominationRole,
      status: { $in: ["open", "voting"] as const },
      createdAt: { $gte: election.startedAt },
    };
    const winningNomination = await nominations.findOne({
      _id: winnerObjectId,
      ...liveNominations,
    });
    if (!winningNomination) throw conflict("Winner nomination is no longer on this ballot");

    const closed = await elections.updateOne(
      { _id: electionId, status: "voting", startedAt: election.startedAt },
      { $set: { status: "closed", updatedAt: now } }
    );
    if (closed.matchedCount !== 1) throw conflict("This leadership election changed");

    const confirmed = await nominations.updateOne(
      { _id: winnerObjectId, ...liveNominations, createdAt: winningNomination.createdAt },
      { $set: { status: "confirmed", updatedAt: now } }
    );
    if (confirmed.matchedCount !== 1) throw conflict("Winner nomination changed");

    await nominations.updateMany(
      { _id: { $ne: winnerObjectId }, ...liveNominations },
      { $set: { status: "failed", updatedAt: now } }
    );
    await congressLeadersCollection(transactionDb).updateOne(
      { role: congressRole },
      {
        $set: {
          characterId: winningNomination.nomineeId,
          characterName: winningNomination.nomineeName,
          party: winningNomination.nomineeParty,
          electedAt: now,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );
    return winningNomination;
  });

  markCongressLeadershipHeld(db, winner.nomineeId.toString(), now).catch(() => {});
  return NextResponse.json({ message: `${winner.nomineeName} confirmed as ${roleLabel}` });
}

async function handleUSFail(
  db: Awaited<ReturnType<typeof getDb>>,
  type: ElectionType,
  _electionId: string,
  role: string | undefined
) {
  const now = new Date();

  let nominationsCollection: Collection<Document>;
  let electionsCollection: Collection<Document>;
  let electionQuery: Record<string, unknown>;
  let nominationRoleFilter: Record<string, unknown> = {};

  if (type === "speaker") {
    nominationsCollection = speakerNominationsCollection<Document>(db);
    electionsCollection = speakerElectionsCollection<Document>(db);
    electionQuery = { _id: "current" };
  } else if (type === "house_leadership") {
    if (!role) throw new Error("role is required for house_leadership");
    nominationsCollection = houseLeadershipNominationsCollection<Document>(db);
    electionsCollection = houseLeadershipElectionsCollection<Document>(db);
    electionQuery = { _id: role };
    nominationRoleFilter = { role };
  } else {
    if (!role) throw new Error("role is required for senate_leadership");
    nominationsCollection = senateLeadershipNominationsCollection<Document>(db);
    electionsCollection = senateLeadershipElectionsCollection<Document>(db);
    electionQuery = { _id: role };
    nominationRoleFilter = { role };
  }

  // Fail all open nominations
  await nominationsCollection.updateMany(
    {
      ...nominationRoleFilter,
      status: { $nin: ["confirmed", "failed", "cancelled"] },
    },
    { $set: { status: "failed", updatedAt: now } }
  );

  // Close election
  await electionsCollection.updateOne(electionQuery, {
    $set: { status: "closed", updatedAt: now },
  });

  return NextResponse.json({ message: "Election failed and closed." });
}

async function handleUSCancel(
  db: Awaited<ReturnType<typeof getDb>>,
  type: ElectionType,
  _electionId: string,
  role: string | undefined
) {
  const now = new Date();

  let nominationsCollection: Collection<Document>;
  let electionsCollection: Collection<Document>;
  let electionQuery: Record<string, unknown>;
  let nominationRoleFilter: Record<string, unknown> = {};

  if (type === "speaker") {
    nominationsCollection = speakerNominationsCollection<Document>(db);
    electionsCollection = speakerElectionsCollection<Document>(db);
    electionQuery = { _id: "current" };
  } else if (type === "house_leadership") {
    if (!role) throw new Error("role is required for house_leadership");
    nominationsCollection = houseLeadershipNominationsCollection<Document>(db);
    electionsCollection = houseLeadershipElectionsCollection<Document>(db);
    electionQuery = { _id: role };
    nominationRoleFilter = { role };
  } else {
    if (!role) throw new Error("role is required for senate_leadership");
    nominationsCollection = senateLeadershipNominationsCollection<Document>(db);
    electionsCollection = senateLeadershipElectionsCollection<Document>(db);
    electionQuery = { _id: role };
    nominationRoleFilter = { role };
  }

  // Cancel all open nominations
  await nominationsCollection.updateMany(
    {
      ...nominationRoleFilter,
      status: { $nin: ["confirmed", "failed", "cancelled"] },
    },
    { $set: { status: "cancelled", updatedAt: now } }
  );

  // Cancel election
  await electionsCollection.updateOne(electionQuery, {
    $set: { status: "cancelled", updatedAt: now },
  });

  return NextResponse.json({ message: "Election cancelled." });
}

async function handleUKAction(
  db: Awaited<ReturnType<typeof getDb>>,
  type: ElectionType,
  action: "pass" | "fail" | "cancel",
  electionId: string
) {
  const now = new Date();
  const collection =
    type === "confidence_vote"
      ? confidenceVotesCollection<Document>(db)
      : noConfidenceVotesCollection<Document>(db);

  const statusMap = {
    pass: "passed",
    fail: "failed",
    cancel: "cancelled",
  } as const;

  const voteOid = new ObjectId(electionId);
  const result = await collection.updateOne(
    { _id: voteOid },
    {
      $set: {
        status: statusMap[action],
        closedAt: now,
        updatedAt: now,
      },
    }
  );

  if (result.matchedCount === 0) {
    return errorResponse(404, "Vote not found");
  }

  // Clear activeVoteId on governmentFormations if this vote was the active one
  await getGovernmentFormationsCollection(db).updateOne(
    { activeVoteId: voteOid },
    { $set: { activeVoteId: null, updatedAt: now } }
  );

  // If no-confidence passed via admin, collapse government to pending
  if (type === "no_confidence_vote" && action === "pass") {
    const { tallyCommonsSeatsByParty, getLargestParty } =
      await import("@/lib/countries/uk/governmentFormation");
    const seatsByParty = await tallyCommonsSeatsByParty(db);
    const governingPartyId = getLargestParty(seatsByParty);

    await getGovernmentFormationsCollection(db).updateOne(
      { _id: "UK" },
      {
        $set: {
          status: "pending",
          formationType: null,
          lostMajority: false,
          pmCharacterId: null,
          pmName: null,
          governingPartyId,
          seatsByParty,
          collapsedAt: now,
          formedAt: null,
          updatedAt: now,
        },
      }
    );
    // Clear cabinet
    await Promise.all([
      cabinetMembersCollection<Document>(db).deleteMany({ countryId: "UK" }),
      ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId: "UK" }),
    ]);
    // Clear PM office from UK characters only — other countries have their own PM
    await charactersCollection(db).updateMany(
      { "currentOffice.type": "primeMinister", countryId: "UK" },
      { $set: { currentOffice: null, updatedAt: now } }
    );
  }

  const actionLabel = action === "pass" ? "passed" : action === "fail" ? "failed" : "cancelled";
  return NextResponse.json({
    message: `Vote ${actionLabel}.`,
  });
}

export async function POST(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, actionSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { type, action, electionId, winnerId, role } = parsed.data;
    const db = await getDb();

    const isUSType =
      type === "speaker" || type === "house_leadership" || type === "senate_leadership";

    if (isUSType) {
      if (action === "pass") {
        if (!winnerId) {
          return errorResponse(400, "winnerId is required for pass action");
        }
        return await handleUSPass(db, type, electionId, winnerId, role);
      }
      if (action === "fail") {
        return handleUSFail(db, type, electionId, role);
      }
      return handleUSCancel(db, type, electionId, role);
    }

    // UK types
    return handleUKAction(db, type, action, electionId);
  } catch (error) {
    return handleRouteError(error);
  }
}
