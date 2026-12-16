import type { Db, ObjectId } from "mongodb";
import { conflict, forbidden } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  commonsSpeakerNominations,
  countCommonsSpeakerElection,
  eligibleCommonsSpeakerMembers,
  newCommonsSpeakerElection,
  type CommonsSpeakerMember,
  type CommonsSpeakerState,
} from "./rules";

type NamedMember = CommonsSpeakerMember & { name: string };

export async function loadCommonsSpeakerElection(db: Db) {
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { ukCommonsSpeaker: 1 } }
  );
  const lastElection = await electionsCollection(db).findOne(
    {
      countryId: "UK",
      electionType: { $in: ["commons", "snap_commons"] },
      status: "resolved",
    },
    {
      sort: { endTurn: -1, endTime: -1 },
      projection: { endTurn: 1, endTime: 1, cycle: 1 },
    }
  );
  const parliament = String(lastElection?.endTurn ?? lastElection?.endTime?.getTime() ?? "opening");
  const officials = await electedOfficialsCollection(db)
    .find({ countryId: "UK", officeType: "commons" })
    .toArray();
  const membersById = new Map<string, NamedMember>();
  for (const official of officials) {
    const id = (official.isNPP ? official.nppId : official.characterId)?.toString();
    if (!id) continue;
    const seats = official.seatsHeld ?? 1;
    const current = membersById.get(id);
    if (current) current.seats += seats;
    else {
      membersById.set(id, {
        id,
        name: official.characterName ?? "MP",
        party: official.party === "independent" ? "" : (official.party ?? ""),
        seats,
        isNpp: official.isNPP === true,
      });
    }
  }
  const cabinet = await cabinetMembersCollection(db)
    .find({ countryId: "UK" }, { projection: { characterId: 1, nppId: 1 } })
    .toArray();
  const government = await getGovernmentFormationsCollection(db).findOne(
    { _id: "UK" },
    { projection: { pmCharacterId: 1, pmNppId: 1 } }
  );
  const executiveIds = [
    government?.pmCharacterId,
    government?.pmNppId,
    ...cabinet.flatMap((minister) => [minister.characterId, minister.nppId]),
  ];
  const executives = new Set(executiveIds.flatMap((id) => (id ? [id.toString()] : [])));
  return {
    state: game?.ukCommonsSpeaker,
    parliament,
    members: [...membersById.values()],
    executives,
  };
}

async function saveCommonsSpeakerState(
  db: Db,
  previous: CommonsSpeakerState | undefined,
  next: Omit<CommonsSpeakerState, "revision">
): Promise<boolean> {
  const changed = await gameStateCollection(db).updateOne(
    {
      _id: "current",
      "ukCommonsSpeaker.revision": previous?.revision ?? { $exists: false },
    },
    { $set: { ukCommonsSpeaker: { ...next, revision: (previous?.revision ?? 0) + 1 } } }
  );
  return changed.modifiedCount > 0;
}

export async function processCommonsSpeakerElection(db: Db, currentTurn: number): Promise<void> {
  const { state, parliament, members, executives } = await loadCommonsSpeakerElection(db);
  const eligible = eligibleCommonsSpeakerMembers(members, executives);
  if (eligible.length === 0) return;
  const sameParliament = state?.parliament === parliament;
  if (
    sameParliament &&
    state?.holder &&
    eligible.some((member) => member.id === state.holder?.memberId)
  ) {
    return;
  }

  const election = sameParliament ? state?.election : undefined;
  if (!election) {
    await saveCommonsSpeakerState(db, state, {
      parliament,
      election: newCommonsSpeakerElection(currentTurn),
    });
    return;
  }
  if (currentTurn < election.votingEndsOnTurn) return;

  const nominees = commonsSpeakerNominations(
    members,
    executives,
    election.nominations,
    election.nominationEndsOnTurn
  );
  const { ranked, winnerId } = countCommonsSpeakerElection(
    members,
    executives,
    nominees,
    election.ballots
  );
  await saveCommonsSpeakerState(db, state, {
    parliament,
    lastResult: ranked,
    ...(winnerId
      ? { holder: { memberId: winnerId, electedOnTurn: currentTurn } }
      : { election: newCommonsSpeakerElection(currentTurn) }),
  });
}

type SpeakerAction = { action: "nominate" } | { action: "vote"; candidateId: string };

export async function actOnCommonsSpeakerElection(
  db: Db,
  characterId: ObjectId,
  action: SpeakerAction,
  currentTurn: number
): Promise<{ status: number; error?: string }> {
  const { state, parliament, members, executives } = await loadCommonsSpeakerElection(db);
  const memberId = characterId.toString();
  if (!members.some((member) => member.id === memberId && !member.isNpp)) {
    return { status: 403, error: "Only sitting Commons MPs can take part." };
  }
  const election = state?.election;
  if (
    !state ||
    state.parliament !== parliament ||
    !election ||
    currentTurn >= election.votingEndsOnTurn
  ) {
    return { status: 409, error: "There is no open Speaker election." };
  }

  if (action.action === "nominate") {
    if (currentTurn >= election.nominationEndsOnTurn) {
      return { status: 409, error: "Speaker nominations have closed." };
    }
    if (executives.has(memberId)) {
      return {
        status: 403,
        error: "The Prime Minister and Cabinet ministers cannot stand for Speaker.",
      };
    }
    if (!election.nominations.some((entry) => entry.memberId === memberId)) {
      election.nominations.push({ memberId, nominatedOnTurn: currentTurn });
    }
  } else {
    if (currentTurn < election.nominationEndsOnTurn) {
      return { status: 409, error: "Speaker voting opens when nominations close." };
    }
    const nominees = commonsSpeakerNominations(
      members,
      executives,
      election.nominations,
      election.nominationEndsOnTurn
    );
    if (!nominees.some((entry) => entry.memberId === action.candidateId)) {
      return { status: 400, error: "Choose an eligible Speaker candidate." };
    }
    election.ballots[memberId] = action.candidateId;
  }
  if (!(await saveCommonsSpeakerState(db, state, { ...state, election }))) {
    return { status: 409, error: "The Speaker election changed. Please try again." };
  }
  return { status: 200 };
}

export async function assertSpeakerCanJoinCabinet(
  db: Db,
  countryId: CountryId,
  characterIds: readonly ObjectId[]
): Promise<void> {
  if (countryId !== COUNTRY_CONFIGS.UK.id) return;
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { ukCommonsSpeaker: 1 } }
  );
  const speaker = game?.ukCommonsSpeaker;
  if (!speaker) return;
  if (characterIds.some((id) => id.toString() === speaker.holder?.memberId)) {
    throw forbidden("The Commons Speaker cannot serve in the Cabinet.");
  }
  const claim = await gameStateCollection(db).updateOne(
    { _id: "current", "ukCommonsSpeaker.revision": speaker.revision },
    { $inc: { "ukCommonsSpeaker.revision": 1 } }
  );
  if (claim.modifiedCount === 0) throw conflict("The Commons Speaker election changed. Try again.");
}

export async function commonsSpeakerHolderId(db: Db, countryId: CountryId): Promise<string | null> {
  if (countryId !== COUNTRY_CONFIGS.UK.id) return null;
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { "ukCommonsSpeaker.holder.memberId": 1 } }
  );
  return game?.ukCommonsSpeaker?.holder?.memberId ?? null;
}

export async function vacateCommonsSpeakerForPrimeMinister(
  db: Db,
  countryId: CountryId,
  incomingId: ObjectId | null | undefined
): Promise<void> {
  if (countryId !== COUNTRY_CONFIGS.UK.id || !incomingId) return;
  await gameStateCollection(db).updateOne(
    { _id: "current", "ukCommonsSpeaker.holder.memberId": incomingId.toString() },
    { $unset: { "ukCommonsSpeaker.holder": "" }, $inc: { "ukCommonsSpeaker.revision": 1 } }
  );
}
