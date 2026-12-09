/**
 * GET  /api/admin/leadership-elections — list leadership elections by type
 * POST /api/admin/leadership-elections — force pass/fail/cancel on elections
 */
import { NextResponse } from "next/server";
import { ObjectId, type Collection } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { markCongressLeadershipHeld } from "@/lib/wiki/markCongressLeadership";
import { z } from "zod";
import type {
  HouseLeadershipNomination,
  SenateLeadershipNomination,
  CongressLeader,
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

/** Map from election type + role to CongressLeader role key */
function getCongressLeaderRole(type: string, role?: string): CongressLeader["role"] | null {
  if (type === "speaker") return "speaker_of_the_house";
  if (type === "house_leadership") {
    if (role === "majority_leader") return "majority_leader_house";
    if (role === "minority_leader") return "minority_leader_house";
  }
  if (type === "senate_leadership") {
    if (role === "pro_tempore") return "president_pro_tempore";
    if (role === "majority_leader") return "majority_leader_senate";
    if (role === "minority_leader") return "minority_leader_senate";
  }
  return null;
}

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

async function handleUSPass(
  db: Awaited<ReturnType<typeof getDb>>,
  type: ElectionType,
  electionId: string,
  winnerId: string,
  role: string | undefined
) {
  const now = new Date();

  // Determine collections and election query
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

  // Find the winning nomination
  const winner = await nominationsCollection.findOne({
    _id: new ObjectId(winnerId),
    ...nominationRoleFilter,
  });
  if (!winner) {
    return errorResponse(404, "Winner nomination not found");
  }

  // Set winner to confirmed, others to failed
  await nominationsCollection.updateOne(
    { _id: new ObjectId(winnerId) },
    { $set: { status: "confirmed", updatedAt: now } }
  );

  await nominationsCollection.updateMany(
    {
      _id: { $ne: new ObjectId(winnerId) },
      ...nominationRoleFilter,
      status: { $nin: ["confirmed", "failed", "cancelled"] },
    },
    { $set: { status: "failed", updatedAt: now } }
  );

  // Close the election
  await electionsCollection.updateOne(electionQuery, {
    $set: { status: "closed", updatedAt: now },
  });

  // Upsert congress leader
  const congressRole = getCongressLeaderRole(type, role);
  if (congressRole) {
    await congressLeadersCollection(db).updateOne(
      { role: congressRole },
      {
        $set: {
          characterId: winner.nomineeId as ObjectId,
          characterName: winner.nomineeName as string,
          party: (winner.nomineeParty as string | undefined) ?? undefined,
          electedAt: now,
          updatedAt: now,
        },
        $setOnInsert: {
          createdAt: now,
        },
      },
      { upsert: true }
    );

    // Mark wiki record (fire-and-forget)
    markCongressLeadershipHeld(db, (winner.nomineeId as ObjectId).toString(), now).catch(() => {});
  }

  return NextResponse.json({
    message: `${winner.nomineeName as string} confirmed as ${type === "speaker" ? SPEAKER_ROLE_LABEL : ((type === "house_leadership" ? HOUSE_ROLE_LABELS[role!] : SENATE_ROLE_LABELS[role!]) ?? role)}`,
  });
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
        return handleUSPass(db, type, electionId, winnerId, role);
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
