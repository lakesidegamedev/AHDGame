import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { InfluenceType } from "@/lib/db/types/nppInfluence";
import type { CountryId } from "@/lib/constants/countries";
import { isNationalCampaigner } from "@/lib/parties/access";
import { getPartyRoleLabel } from "@/lib/parties/partyRoleLabels";
import { INFLUENCE_ACTIONS } from "./constants";
import { activeNppElectionCandidacyFilter } from "@/lib/elections/nppCandidacyQuery";
import { calculateRelocationCapacity } from "@/lib/npp/recruitment";
import { getPartyFrontier, isInFrontier } from "@/lib/parties/partyFrontier";
import { getRelocationTerritory, PARTY_TERRITORY_WARNING } from "@/lib/parties/relocationTerritory";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { isSelfEndorsementCandidate } from "@/lib/nppEndorsements";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";

function getNPPCountry(npp: NPP): CountryId {
  return npp.countryId as CountryId;
}

/**
 * Reject party-influence stat-mutation actions when the target NPP's stat is
 * already pinned at the cap/floor. Without this, the party action pool +
 * treasury are debited for a clamped no-op write — same UX bug as the
 * simpleInfluence player path.
 *
 * Covers all four stat-mutating party-influence actions:
 * - boost_favorability  → npp.favorability cap 100
 * - boost_influence     → npp.politicalInfluence cap 100
 * - boost_loyalty       → npp.personality.loyalty cap 100
 * - reduce_stubbornness → npp.personality.stubbornness floor 0
 */
function checkTargetStatCap(
  npp: NPP,
  influenceType: InfluenceType
): { valid: boolean; error?: string } {
  if (influenceType === "boost_favorability" && (npp.favorability ?? 50) >= 100) {
    return {
      valid: false,
      error: `${npp.name}'s favorability is already maxed (100%). Wait for it to decay before boosting again.`,
    };
  }
  if (influenceType === "boost_influence" && (npp.politicalInfluence ?? 0) >= 100) {
    return {
      valid: false,
      error: `${npp.name}'s political influence is already maxed (100%).`,
    };
  }
  if (influenceType === "boost_loyalty" && (npp.personality?.loyalty ?? 50) >= 100) {
    return {
      valid: false,
      error: `${npp.name}'s loyalty is already maxed (100%).`,
    };
  }
  if (influenceType === "reduce_stubbornness" && (npp.personality?.stubbornness ?? 50) <= 0) {
    return {
      valid: false,
      error: `${npp.name}'s stubbornness is already at the floor (0%).`,
    };
  }
  return { valid: true };
}

export async function hasActivePlayersInState(stateId: string, partyId: string): Promise<boolean> {
  const db = await getDb();
  const playerCount = await charactersCollection(db).countDocuments({
    homeState: stateId,
    party: partyId,
  });
  return playerCount > 0;
}

export async function getStatesWithoutPlayers(
  partyId: string,
  countryId: CountryId
): Promise<string[]> {
  const db = await getDb();
  const statesWithPlayers = await charactersCollection(db).distinct("homeState", {
    party: partyId,
    countryId,
  });
  const allStates = await statesCollection(db)
    .find({ countryId })
    .project<{ _id: string }>({ _id: 1 })
    .map((s) => s._id)
    .toArray();
  return allStates.filter((s) => !statesWithPlayers.includes(s));
}

export async function validateStatePartyInfluence(
  statePartyOrg: StatePartyOrg,
  npp: NPP,
  influenceType: InfluenceType,
  _fundAmount: number,
  actorCharacterId: ObjectId,
  context?: { electionId?: string; candidateId?: string; targetStateId?: string },
  existingDb?: Db
): Promise<{ valid: boolean; error?: string }> {
  const db = existingDb ?? (await getDb());

  const isChair = statePartyOrg.chairId?.equals(actorCharacterId);
  const isViceChair = statePartyOrg.viceChairId?.equals(actorCharacterId);
  const actor = await charactersCollection(db).findOne({ _id: actorCharacterId });
  if (!actor) return { valid: false, error: "Actor not found" };

  const user = await usersCollection<Document>(db).findOne({ _id: actor.userId });
  const isAdmin = user?.isAdmin || false;
  const electionRequest =
    influenceType === "endorse_candidate" || influenceType === "oppose_candidate";
  if (electionRequest && !isChair && !isViceChair)
    return {
      valid: false,
      error: "Only the state party chair or vice chair can request an election position.",
    };
  if (electionRequest) {
    if (actor.party !== statePartyOrg.partyId || actor.homeState !== statePartyOrg.stateId)
      return { valid: false, error: "The state officer must remain a local member of this party." };
    const countryId = statePartyOrg.countryId ?? "US";
    if ((actor.countryId ?? "US") !== countryId || (npp.countryId ?? "US") !== countryId)
      return { valid: false, error: "The requester and NPP must belong to this country." };
    if (
      !context?.electionId ||
      !ObjectId.isValid(context.electionId) ||
      !context.candidateId ||
      !ObjectId.isValid(context.candidateId)
    )
      return { valid: false, error: "Select an election and candidate." };
    const electionId = new ObjectId(context.electionId);
    const election = await electionsCollection(db).findOne({
      _id: electionId,
      countryId,
      state: { $in: [statePartyOrg.stateId, countryId] },
      status: "active",
      resolving: { $ne: true },
    });
    if (!election) return { valid: false, error: "Select an active election in this state." };
    const candidate = await electionCandidatesCollection(db).findOne({
      _id: new ObjectId(context.candidateId),
      electionId,
      status: "active",
    });
    if (!candidate || isSelfEndorsementCandidate(npp, candidate))
      return { valid: false, error: "Select another active candidate in this election." };
  }

  if (!isChair && !isViceChair && !isAdmin) {
    return {
      valid: false,
      error: "Only the State Party Chair or Vice Chair can use party influence.",
    };
  }

  if (influenceType === "relocate_state") {
    return {
      valid: false,
      error: "Only national party leadership can request that an NPP relocate states.",
    };
  }

  if (npp.homeState !== statePartyOrg.stateId) {
    return {
      valid: false,
      error:
        "This NPP is not in your state. State parties can only influence NPPs in their own state.",
    };
  }

  if (npp.party !== statePartyOrg.partyId) {
    return { valid: false, error: "State parties can only influence NPPs of their own party." };
  }

  // Affordability (Action Points + currency-based treasury cost) is enforced
  // atomically by the executor's debit — no stale Political-Strength check here.

  if (npp.retiredAt) {
    return { valid: false, error: "This NPP has retired from politics." };
  }

  const capCheck = checkTargetStatCap(npp, influenceType);
  if (!capCheck.valid) return capCheck;

  const actionWithdrawCheck = await validateNppMustBeCandidateForAction(
    db,
    influenceType,
    context,
    npp
  );
  if (!actionWithdrawCheck.valid) return actionWithdrawCheck;

  return { valid: true };
}

export async function validateNationalPartyInfluence(
  party: PoliticalParty,
  npp: NPP,
  influenceType: InfluenceType,
  _fundAmount: number,
  actorCharacterId: ObjectId,
  context?: { electionId?: string; candidateId?: string; targetStateId?: string },
  existingDb?: Db
): Promise<{ valid: boolean; error?: string }> {
  const db = existingDb ?? (await getDb());

  const isChair = party.chairId?.equals(actorCharacterId);
  const isViceChair = party.viceChairId?.equals(actorCharacterId);
  const actor = await charactersCollection(db).findOne({ _id: actorCharacterId });
  if (!actor) return { valid: false, error: "Actor not found" };

  const user = await usersCollection<Document>(db).findOne({ _id: actor.userId });
  const isAdmin = user?.isAdmin || false;
  const isCampaigner = isNationalCampaigner(party, actorCharacterId);

  if (!isChair && !isViceChair && !isAdmin && !isCampaigner) {
    return {
      valid: false,
      error: `Only the ${getPartyRoleLabel(party.countryId, "chair")}, ${getPartyRoleLabel(party.countryId, "viceChair")}, or a confirmed campaigner can use party influence.`,
    };
  }

  const partyCountryId = (party.countryId ?? "US") as CountryId;
  const nppCountryId = getNPPCountry(npp);
  if (npp.party !== String(party.sequentialId) || nppCountryId !== partyCountryId) {
    return { valid: false, error: "National parties can only influence NPPs of their own party." };
  }

  // Affordability (Action Points + currency-based treasury cost) is enforced
  // atomically by the executor's debit — no stale Political-Strength check here.

  if (npp.retiredAt) {
    return { valid: false, error: "This NPP has retired from politics." };
  }

  const capCheck = checkTargetStatCap(npp, influenceType);
  if (!capCheck.valid) return capCheck;

  const relocationCheck = await validateNppStateRelocationRequest(
    db,
    npp,
    influenceType,
    context,
    partyCountryId
  );
  if (!relocationCheck.valid) return relocationCheck;

  const actionWithdrawCheck = await validateNppMustBeCandidateForAction(
    db,
    influenceType,
    context,
    npp
  );
  if (!actionWithdrawCheck.valid) return actionWithdrawCheck;

  return { valid: true };
}

async function validateNppStateRelocationRequest(
  db: Awaited<ReturnType<typeof getDb>>,
  npp: NPP,
  influenceType: InfluenceType,
  context: { electionId?: string; candidateId?: string; targetStateId?: string } | undefined,
  countryId: CountryId
): Promise<{ valid: boolean; error?: string }> {
  if (influenceType !== "relocate_state") {
    return { valid: true };
  }

  const targetStateId = context?.targetStateId?.trim();
  if (!targetStateId) {
    return { valid: false, error: "Select a target state for this relocation request." };
  }

  if (targetStateId === npp.homeState) {
    return { valid: false, error: "This NPP already lives in that state." };
  }

  const targetState = await statesCollection(db).findOne({ _id: targetStateId, countryId });
  if (!targetState) {
    return { valid: false, error: "Target state not found in this country." };
  }

  // Growth frontier: relocation cannot teleport a party into a region it does
  // not already reach. Without this the recruitment gate is bypassable by
  // moving one NPP and letting the new presence open the frontier.
  const { presence, frontier } = await getPartyFrontier(db, countryId, npp.party);
  if (!isInFrontier(presence, frontier, targetStateId)) {
    return {
      valid: false,
      error: `Your party is not established in or next to ${targetState.name}, or this region does not help reconnect its disconnected territory. Relocate into an existing or eligible connecting region.`,
    };
  }

  const territory = await getRelocationTerritory(db, countryId, npp.party, { nppId: npp._id });
  if (!territory.canMoveTo(targetStateId)) {
    return { valid: false, error: PARTY_TERRITORY_WARNING };
  }

  const targetStatePartyOrg = await statePartyOrgCollection(db).findOne({
    _id: `${targetStateId}_${npp.party}`,
  });
  const targetOrgLevel = targetStatePartyOrg?.organization ?? 0;
  const [targetStateNppCount, regionCount, partyNppCount] = await Promise.all([
    nppsCollection(db).countDocuments({
      party: npp.party,
      homeState: targetStateId,
      retiredAt: null,
    }),
    statesCollection(db).countDocuments({ countryId }),
    nppsCollection(db).countDocuments({ party: npp.party, retiredAt: null }),
  ]);
  // Relocation is net-zero nationally, so it is capped by the roster-aware
  // relocation capacity, not the recruitment growth cap. See
  // `calculateRelocationCapacity`.
  const maxSlots = calculateRelocationCapacity(targetOrgLevel, partyNppCount, regionCount);
  if (targetStateNppCount >= maxSlots) {
    return {
      valid: false,
      error: `${targetState.name} is at capacity for your party (${targetStateNppCount}/${maxSlots} politicians). Build your party organization there, or move a politician out first.`,
    };
  }

  return { valid: true };
}

async function validateNppMustBeCandidateForAction(
  db: Awaited<ReturnType<typeof getDb>>,
  influenceType: InfluenceType,
  context: { electionId?: string; candidateId?: string } | undefined,
  npp: NPP
): Promise<{ valid: boolean; error?: string }> {
  const actionConfig = INFLUENCE_ACTIONS[influenceType];
  if (!actionConfig.nppMustBeCandidate) {
    return { valid: true };
  }
  if (!context?.electionId) {
    return { valid: false, error: "This action requires selecting an election." };
  }

  let electionObjId: ObjectId;
  try {
    electionObjId = new ObjectId(context.electionId);
  } catch {
    return { valid: false, error: "Invalid election ID." };
  }

  const cand = await electionCandidatesCollection(db).findOne(
    activeNppElectionCandidacyFilter(electionObjId, npp._id)
  );
  if (!cand) {
    return {
      valid: false,
      error: "This NPP is not an active candidate in the selected election.",
    };
  }

  return { valid: true };
}
