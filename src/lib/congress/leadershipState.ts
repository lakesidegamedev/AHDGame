import type { Db, Filter, ObjectId } from "mongodb";
import { getPartyHex } from "@/lib/utils/politics";
import { getGameTime } from "@/lib/time/gameTime";
import { resolveLeadershipElection, isLeadershipElectionClosed } from "./leadershipElections";
import type {
  CongressLeader,
  SenateLeadershipElection,
  HouseLeadershipElection,
  SenateLeadershipElectionRole,
  HouseLeadershipElectionRole,
  SenateLeadershipNomination,
  HouseLeadershipNomination,
  LeadershipRole,
} from "@/lib/db/types/leadership";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import {
  computeCongressLeadershipTally,
  type VoteByParty,
} from "@/lib/congress/governmentVoteBreakdown";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { hydrateCharacterAvatars } from "@/lib/character/avatarHydration";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";

export interface LeaderDisplay {
  characterId: string;
  /** Sequential ID for stable URLs (prefer this over characterId) */
  sequentialId: number | null;
  characterName: string;
  avatarUrl?: string;
  borderKey?: string | null;
  tintColor?: string | null;
  party: string;
  partyName: string;
  partyColor: string;
  state?: string;
  electedAt: string | null;
  isNPP: boolean;
}

export interface CandidacyDisplay {
  id: string;
  nomineeId: string;
  nomineeName: string;
  nomineeParty: string;
  nomineePartyName: string;
  nomineePartyColor: string;
  nomineeState?: string;
  nominatedByName: string;
  avatarUrl?: string;
  borderKey?: string | null;
  tintColor?: string | null;
  status: string;
  votesFor: number;
  /** Party-level tally when any votes have been cast (same shape as bill votes). */
  voteByParty?: VoteByParty[];
  isMyVote: boolean;
  isMyCandidate: boolean;
}

export interface LeadershipElectionState {
  current: LeaderDisplay | null;
  candidacies: CandidacyDisplay[];
  election: {
    status: "voting" | "closed" | "cancelled" | "none";
    endsAt: string | null;
    endsOnTurn: number | null;
    startedAt: string | null;
  };
  partyLabel: string;
  partySeats: number;
  isMember: boolean;
  isInParty: boolean;
  hasActiveCandidacy: boolean;
  myVoteId: string | null;
  /** Nomination ID where the viewer's current vote was force-set by a Player Whip. */
  myWhippedFromVoteId: string | null;
  /** Pre-whip value: a previous candidacy ObjectId string or "unvoted". */
  myWhippedFromOriginal: string | null;
}

export interface LeadershipRoleSpec {
  role: SenateLeadershipElectionRole | HouseLeadershipElectionRole;
  leaderRole: LeadershipRole;
  eligiblePartySlugs: Iterable<string> | null;
  partySeats: number;
  partyLabel: string;
}

export interface LeadershipViewer {
  partyMap: Map<string, PoliticalParty>;
  myCharacterId: string | null;
  myParty: string | null;
  isMember: boolean;
}

type ChamberElection = SenateLeadershipElection | HouseLeadershipElection;
type GameTime = Awaited<ReturnType<typeof getGameTime>>;

/**
 * Reads every requested role's election in one query, resolving those whose
 * window has closed first so the caller never shows a finished race as still
 * open. Results follow the order of `specs`.
 */
async function loadFreshElections(
  db: Db,
  specs: LeadershipRoleSpec[],
  chamber: "senate" | "house"
): Promise<Array<{ election: ChamberElection | null; gameTime: GameTime }>> {
  const electionCollection =
    chamber === "senate" ? "senateLeadershipElections" : "houseLeadershipElections";
  const collection = db.collection<ChamberElection>(electionCollection);
  const roles = specs.map((spec) => spec.role);

  const [docs, gameTime] = await Promise.all([
    collection.find({ _id: { $in: roles } }).toArray(),
    // Use the game clock so the endsAt window matches turn-based resolution
    // even when real time has drifted.
    getGameTime(),
  ]);
  const byRole = new Map<string, ChamberElection>(docs.map((doc) => [String(doc._id), doc]));

  return Promise.all(
    specs.map(async (spec) => {
      let election = byRole.get(spec.role) ?? null;
      if (
        election?.status === "voting" &&
        isLeadershipElectionClosed(election, gameTime.currentTurn, gameTime.effectiveNow)
      ) {
        await resolveLeadershipElection(db, spec.role, spec.leaderRole, chamber, false);
        election = await collection.findOne({ _id: spec.role });
      }
      return { election, gameTime };
    })
  );
}

/**
 * One read of every requested leader seat plus the character, NPP and border
 * data needed to display them. Taken only after all elections are resolved,
 * because resolving a race writes the seat it fills.
 */
async function loadLeaderDisplays(
  db: Db,
  leaderRoles: LeadershipRole[],
  partyMap: Map<string, PoliticalParty>
): Promise<Map<LeadershipRole, LeaderDisplay>> {
  const leaderDocs = await congressLeadersCollection(db)
    .find({ role: { $in: leaderRoles } })
    .toArray();
  // First doc per role, matching the per-role findOne this replaces.
  const docByRole = new Map<LeadershipRole, CongressLeader>();
  for (const doc of leaderDocs) if (!docByRole.has(doc.role)) docByRole.set(doc.role, doc);
  const seated = [...docByRole.values()].filter(
    (doc): doc is CongressLeader & { characterId: ObjectId } => !!doc.characterId
  );
  const out = new Map<LeadershipRole, LeaderDisplay>();
  if (seated.length === 0) return out;

  const holderIds = seated.map((doc) => doc.characterId);
  const rawChars = await charactersCollection(db)
    .find(
      { _id: { $in: holderIds } },
      { projection: { avatarUrl: 1, homeState: 1, sequentialId: 1, userId: 1 } }
    )
    .toArray();
  const chars = await hydrateCharacterAvatars(db, rawChars);
  const charById = new Map(chars.map((c) => [c._id.toString(), c]));
  const nppIds = holderIds.filter((id) => !charById.has(id.toString()));
  const npps =
    nppIds.length > 0
      ? await nppsCollection(db)
          .find(
            { _id: { $in: nppIds } },
            { projection: { homeState: 1, avatarUrl: 1, sequentialId: 1 } }
          )
          .toArray()
      : [];
  const nppById = new Map(npps.map((n) => [n._id.toString(), n]));
  const borders = await fetchBordersByUserIds(
    db,
    chars.flatMap((c) => (c.userId ? [c.userId] : []))
  );

  for (const leaderDoc of seated) {
    const holderId = leaderDoc.characterId.toString();
    const char = charById.get(holderId);
    const npp = char ? undefined : nppById.get(holderId);
    const leaderBorder = char?.userId ? borders.get(char.userId.toString()) : undefined;
    const p = partyMap.get(leaderDoc.party ?? "");
    out.set(leaderDoc.role, {
      characterId: holderId,
      sequentialId: char?.sequentialId ?? npp?.sequentialId ?? null,
      characterName: leaderDoc.characterName,
      avatarUrl: char?.avatarUrl ?? npp?.avatarUrl,
      borderKey: leaderBorder?.borderKey ?? null,
      tintColor: leaderBorder?.tintColor ?? null,
      party: leaderDoc.party ?? "",
      partyName: p?.name ?? leaderDoc.party ?? "—",
      partyColor: getPartyHex(leaderDoc.party ?? "", p?.color),
      state: char?.homeState ?? npp?.homeState,
      electedAt: leaderDoc.electedAt?.toISOString() ?? null,
      isNPP: !char,
    });
  }
  return out;
}

type ChamberNomination = SenateLeadershipNomination | HouseLeadershipNomination;

interface NomineeDisplay {
  avatarByNominee: Map<string, string | undefined>;
  borderByNominee: Map<
    string,
    { borderKey?: string | null; tintColor?: string | null } | undefined
  >;
}

function isElectionVoting(election: ChamberElection | null, gameTime: GameTime): boolean {
  return (
    election?.status === "voting" &&
    !isLeadershipElectionClosed(election, gameTime.currentTurn, gameTime.effectiveNow)
  );
}

/**
 * One read of the nominations for every requested role. A role that is voting
 * shows its open candidacies, any other role shows its confirmed rows, exactly
 * the per-role filters this replaces. Each role keeps the same
 * `votesFor desc, createdAt asc` order because grouping a sorted list by role
 * preserves the order within each group.
 */
async function loadNominationsByRole(
  db: Db,
  chamber: "senate" | "house",
  roles: LeadershipRoleSpec["role"][],
  votingRoles: Set<LeadershipRoleSpec["role"]>
): Promise<Map<LeadershipRoleSpec["role"], ChamberNomination[]>> {
  const nominationCollection =
    chamber === "senate" ? "senateLeadershipNominations" : "houseLeadershipNominations";
  const voting = [...new Set(roles.filter((role) => votingRoles.has(role)))];
  const settled = [...new Set(roles.filter((role) => !votingRoles.has(role)))];
  const branches: Filter<ChamberNomination>[] = [];
  if (voting.length > 0) {
    branches.push({ role: { $in: voting }, status: { $in: ["open", "voting"] } });
  }
  if (settled.length > 0) branches.push({ role: { $in: settled }, status: "confirmed" });

  const out = new Map<LeadershipRoleSpec["role"], ChamberNomination[]>(
    roles.map((role) => [role, []])
  );
  if (branches.length === 0) return out;
  const nomDocs = await db
    .collection<ChamberNomination>(nominationCollection)
    .find(branches.length === 1 ? branches[0]! : { $or: branches })
    .sort({ votesFor: -1, createdAt: 1 })
    .toArray();
  for (const nom of nomDocs) out.get(nom.role)?.push(nom);
  return out;
}

/** Avatar and border data for every nominee across all roles, read once. */
async function loadNomineeDisplays(db: Db, nomineeIds: ObjectId[]): Promise<NomineeDisplay> {
  const avatarByNominee = new Map<string, string | undefined>();
  const borderByNominee: NomineeDisplay["borderByNominee"] = new Map();
  if (nomineeIds.length === 0) return { avatarByNominee, borderByNominee };

  const nomineeChars = await hydrateCharacterAvatars(
    db,
    await charactersCollection(db)
      .find({ _id: { $in: nomineeIds } }, { projection: { _id: 1, avatarUrl: 1, userId: 1 } })
      .toArray()
  );
  for (const c of nomineeChars) avatarByNominee.set(c._id.toString(), c.avatarUrl);

  const nomBorderMap = await fetchBordersByUserIds(
    db,
    nomineeChars.map((c) => c.userId)
  );
  for (const c of nomineeChars) {
    borderByNominee.set(c._id.toString(), nomBorderMap.get(c.userId.toString()));
  }

  // Fill NPP avatars
  const foundCharIds = new Set(nomineeChars.map((c) => c._id.toString()));
  const nppNomineeIds = nomineeIds.filter((id) => !foundCharIds.has(id.toString()));
  if (nppNomineeIds.length > 0) {
    const nppDocs = await nppsCollection(db)
      .find({ _id: { $in: nppNomineeIds } }, { projection: { _id: 1, avatarUrl: 1 } })
      .toArray();
    for (const npp of nppDocs) {
      avatarByNominee.set(npp._id.toString(), npp.avatarUrl);
    }
  }
  return { avatarByNominee, borderByNominee };
}

/**
 * Builds the complete state for every leadership election shown on a chamber
 * page, in the order of `specs`.
 *
 * Two phases: every closed election is resolved first, then the seated leaders,
 * the nominations and the nominee display data are each read once for all
 * roles. Reading them per role used to cost one round trip per role for each,
 * and a snapshot taken before resolution would show the pre-election state.
 */
export async function buildLeadershipElectionStates(
  db: Db,
  chamber: "senate" | "house",
  specs: LeadershipRoleSpec[],
  viewer: LeadershipViewer
): Promise<LeadershipElectionState[]> {
  const fresh = await loadFreshElections(db, specs, chamber);
  const leaders = await loadLeaderDisplays(
    db,
    specs.map((spec) => spec.leaderRole),
    viewer.partyMap
  );
  const votingRoles = new Set(
    specs
      .filter((_, i) => isElectionVoting(fresh[i]!.election, fresh[i]!.gameTime))
      .map((spec) => spec.role)
  );
  const nominationsByRole = await loadNominationsByRole(
    db,
    chamber,
    specs.map((spec) => spec.role),
    votingRoles
  );
  const nominees = await loadNomineeDisplays(db, [
    ...new Map(
      [...nominationsByRole.values()]
        .flat()
        .map((nom) => [nom.nomineeId.toString(), nom.nomineeId] as const)
    ).values(),
  ]);
  return Promise.all(
    specs.map((spec, i) =>
      buildRoleState(
        db,
        chamber,
        spec,
        viewer,
        fresh[i]!.election,
        leaders.get(spec.leaderRole) ?? null,
        nominationsByRole.get(spec.role) ?? [],
        nominees
      )
    )
  );
}

async function buildRoleState(
  db: Db,
  chamber: "senate" | "house",
  { eligiblePartySlugs, partySeats, partyLabel }: LeadershipRoleSpec,
  { partyMap, myCharacterId, myParty, isMember }: LeadershipViewer,
  election: ChamberElection | null,
  current: LeaderDisplay | null,
  nomDocs: ChamberNomination[],
  { avatarByNominee, borderByNominee }: NomineeDisplay
): Promise<LeadershipElectionState> {
  const eligiblePartySet = new Set(eligiblePartySlugs ?? []);
  const electionStatus = election?.status ?? "none";

  // Build candidacy displays (with party vote breakdown when ballots exist)
  const filteredNoms = nomDocs.filter((n: { status: string }) => n.status !== "confirmed");
  const candidacies: CandidacyDisplay[] = await Promise.all(
    filteredNoms.map(
      async (nom: {
        _id: ObjectId;
        nomineeId: ObjectId;
        nomineeName: string;
        nomineeParty?: string;
        nomineeState?: string;
        nominatedByName: string;
        status: string;
        votesFor: number;
        votes?: Record<string, "for" | "against">;
      }) => {
        const p = partyMap.get(nom.nomineeParty ?? "");
        // One source of truth: the seat-scoped seat-weighted count feeds
        // both the headline and the breakdown so they always agree.
        const tally = await computeCongressLeadershipTally(
          db,
          chamber === "senate" ? "senate" : "house",
          nom.votes
        );
        return {
          id: nom._id.toString(),
          nomineeId: nom.nomineeId.toString(),
          nomineeName: nom.nomineeName,
          nomineeParty: nom.nomineeParty ?? "",
          nomineePartyName: p?.name ?? nom.nomineeParty ?? "Independent",
          nomineePartyColor: getPartyHex(nom.nomineeParty ?? "", p?.color),
          nomineeState: nom.nomineeState,
          nominatedByName: nom.nominatedByName,
          avatarUrl: avatarByNominee.get(nom.nomineeId.toString()),
          borderKey: borderByNominee.get(nom.nomineeId.toString())?.borderKey ?? null,
          tintColor: borderByNominee.get(nom.nomineeId.toString())?.tintColor ?? null,
          status: nom.status,
          votesFor: tally.votesFor,
          voteByParty: tally.voteByParty.length > 0 ? tally.voteByParty : undefined,
          isMyVote: !!myCharacterId && !!nom.votes?.[myCharacterId],
          isMyCandidate: myCharacterId ? nom.nomineeId.toString() === myCharacterId : false,
        };
      }
    )
  );
  // Re-order by the recomputed count so the displayed leader matches the
  // headline numbers (the DB pre-sort used the cached counter).
  candidacies.sort((a, b) => b.votesFor - a.votesFor);

  // Compute user state
  let myVoteId: string | null = null;
  let myWhippedFromVoteId: string | null = null;
  let myWhippedFromOriginal: string | null = null;
  let hasActiveCandidacy = false;
  for (const nom of nomDocs) {
    const n = nom as {
      _id: ObjectId;
      nomineeId: ObjectId;
      votes?: Record<string, unknown>;
      whippedFromVote?: Record<string, string>;
    };
    if (myCharacterId && n.votes?.[myCharacterId]) myVoteId = n._id.toString();
    if (myCharacterId) {
      const wf = n.whippedFromVote?.[myCharacterId];
      if (wf) {
        myWhippedFromVoteId = n._id.toString();
        myWhippedFromOriginal = wf;
      }
    }
    if (myCharacterId && n.nomineeId.toString() === myCharacterId) hasActiveCandidacy = true;
  }

  const isInParty = myParty != null && eligiblePartySet.has(myParty);

  return {
    current,
    candidacies,
    election: {
      status: electionStatus,
      endsAt: election?.endsAt?.toISOString() ?? null,
      endsOnTurn: election?.endsOnTurn ?? null,
      startedAt: election?.startedAt?.toISOString() ?? null,
    },
    partyLabel,
    partySeats,
    isMember,
    isInParty,
    hasActiveCandidacy,
    myVoteId,
    myWhippedFromVoteId,
    myWhippedFromOriginal,
  };
}
