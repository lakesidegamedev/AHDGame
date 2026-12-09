import { NextResponse } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { requireHumanSessionWithCharacter, requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse, statusResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import {
  COUNTRY_CONFIGS,
  getExecutiveEndorseableElectionTypes,
  type CountryId,
} from "@/lib/constants/countries";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import { getGameTime } from "@/lib/time/gameTime";
import { isPrimaryEnded } from "@/lib/elections/phases";
import { createExecutiveEndorsement } from "@/lib/governorOffice/endorsements/createExecutiveEndorsement";
import { getNationalStateId } from "@/lib/policy/nationalStateId";
import { GOVERNOR_ENDORSEMENT_ACTION_COST } from "@/lib/constants/governorOffice";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ExecutiveEndorsement } from "@/lib/db/types/executiveEndorsement";
import type { GovernorOfficeState } from "@/lib/db/types/governorOfficeState";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import { buildPartyIdResolver } from "@/lib/parties/partyMatch";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { executiveEndorsementsCollection } from "@/lib/db/repositories/executiveEndorsements";

// Re-uses electionLabels via the constants/countries re-export.
// Import resolved inline above to keep this file self-contained.

// POST /api/country/[code]/executive/endorsements — sitting leader endorses
// a sub-presidential candidate. Auth: requireHumanSessionWithCharacter; must
// be the seated head of government.
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const leader = await isSittingLeader(db, countryId, auth.user.character._id);
    if (!leader) {
      return errorResponse(403, "Only the sitting leader can endorse from this office");
    }

    const parsed = await parseJsonBody(
      request,
      z.object({
        electionId: z.string().min(1),
        candidateId: z.string().min(1),
      })
    );
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    if (!ObjectId.isValid(parsed.data.electionId) || !ObjectId.isValid(parsed.data.candidateId)) {
      return errorResponse(400, "Invalid id");
    }

    const result = await createExecutiveEndorsement(db, {
      countryId,
      character: auth.user.character,
      electionId: new ObjectId(parsed.data.electionId),
      candidateId: new ObjectId(parsed.data.candidateId),
    });
    return statusResponse(result.status, result.body);
  } catch (error) {
    return handleRouteError(error);
  }
}

// GET /api/country/[code]/executive/endorsements?state=AZ — page payload.
// Returns active endorsements (all states), the country's state list for the
// filter dropdown, available races in the selected state, and the leader's
// Office AP balance for the spend gate.
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const characterId = auth.user.character?._id;
    if (!characterId) {
      return errorResponse(401, "Authentication required");
    }
    const db = await getDb();
    const leader = await isSittingLeader(db, countryId, characterId);
    const isAdmin = auth.user.isAdmin === true;
    if (!leader && !isAdmin) {
      return errorResponse(403, "Not the sitting leader");
    }

    const url = new URL(request.url);
    const selectedState = (url.searchParams.get("state") ?? "").toUpperCase();

    const allowedRaceTypes = getExecutiveEndorseableElectionTypes(countryId);
    const stateId = getNationalStateId(countryId);

    const [activeEndorsements, racesInSelectedState, states, officeState, myParty] =
      await Promise.all([
        executiveEndorsementsCollection(db)
          .find({ countryId, endorsedByCharacterId: characterId, isActive: true })
          .sort({ createdAt: -1 })
          .toArray(),
        selectedState
          ? electionsCollection(db)
              .find({
                countryId,
                state: selectedState,
                status: "active",
                electionType: { $in: allowedRaceTypes },
              })
              .toArray()
          : Promise.resolve([]),
        statesCollection(db)
          .find({ countryId })
          .project<{ _id: string; name: string }>({ _id: 1, name: 1 })
          .sort({ name: 1 })
          .toArray(),
        governorOfficeStateCollection(db).findOne({ countryId, stateId }),
        charactersCollection<{ _id: ObjectId; party?: string }>(db)
          .findOne({ _id: characterId }, { projection: { party: 1 } })
          .then((c) => c?.party ?? null),
      ]);

    const electionIds = racesInSelectedState.map((e) => e._id);
    const stateCandidates = electionIds.length
      ? await electionCandidatesCollection(db)
          .find({ electionId: { $in: electionIds }, status: "active" })
          .toArray()
      : [];

    const resolvePartyId = await buildPartyIdResolver(db, countryId);
    const myCanonicalParty = resolvePartyId(myParty);

    const playerCharacterIds = [
      ...new Set(
        stateCandidates.filter((c) => !c.isNPP && c.characterId).map((c) => c.characterId!)
      ),
    ];
    const playerCharacters = playerCharacterIds.length
      ? await charactersCollection(db)
          .find({ _id: { $in: playerCharacterIds } })
          .project<{ _id: ObjectId; party?: string }>({ _id: 1, party: 1 })
          .toArray()
      : [];
    const currentPartyByCharacterId = new Map(
      playerCharacters.map((c) => [c._id.toString(), c.party ?? null])
    );

    const partyDocs = await politicalPartiesCollection(db)
      .find({ countryId })
      .project<{ sequentialId: number; name: string; color: string; logoUrl?: string }>({
        sequentialId: 1,
        name: 1,
        color: 1,
        logoUrl: 1,
      })
      .toArray();
    const partyBySeq = new Map(partyDocs.map((p) => [String(p.sequentialId), p]));

    const myEndorsedCandidateIds = new Set(activeEndorsements.map((e) => e.candidateId.toString()));

    const priorityIndex = new Map(allowedRaceTypes.map((t, i) => [t, i] as const));
    const sortedElections = [...racesInSelectedState].sort((a, b) => {
      const ap = priorityIndex.get(a.electionType as string) ?? 99;
      const bp = priorityIndex.get(b.electionType as string) ?? 99;
      if (ap !== bp) return ap - bp;
      return (a.senateClass ?? 0) - (b.senateClass ?? 0);
    });

    // Use game-clock effective-now so the phase label matches turn-based resolution.
    const endorsementGameTime = await getGameTime();
    const availableRaces = sortedElections.map((e) => {
      const baseLabel = formatElectionTypeLabel(e.electionType as string, countryId);
      const suffix = [
        e.senateClass ? `Class ${e.senateClass}` : null,
        e.chamberClass ? `Chamber Class ${e.chamberClass}` : null,
        e.totalSeats && e.totalSeats > 1 ? `${e.totalSeats} seats` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const phase: "primary" | "general" = isPrimaryEnded(
        e,
        endorsementGameTime.currentTurn,
        endorsementGameTime
      )
        ? "general"
        : "primary";
      return {
        electionId: e._id.toString(),
        title: suffix ? `${baseLabel} · ${suffix}` : baseLabel,
        phase,
        candidates: stateCandidates
          .filter((c) => c.electionId.toString() === e._id.toString())
          .map((c) => {
            const effectiveParty =
              !c.isNPP && c.characterId
                ? (currentPartyByCharacterId.get(c.characterId.toString()) ?? c.party)
                : c.party;
            const canonicalParty = resolvePartyId(effectiveParty);
            const party = canonicalParty ? partyBySeq.get(canonicalParty) : undefined;
            return {
              id: c._id.toString(),
              name: c.characterName,
              party: effectiveParty,
              partyName: party?.name ?? null,
              partyColor: party?.color ?? null,
              partyLogoUrl: party?.logoUrl ?? null,
              isPartyMatch:
                myCanonicalParty != null &&
                canonicalParty != null &&
                myCanonicalParty === canonicalParty,
              alreadyEndorsedByMe: myEndorsedCandidateIds.has(c._id.toString()),
            };
          }),
      };
    });

    return NextResponse.json({
      countryId,
      viewerIsLeader: leader,
      viewerIsAdmin: isAdmin,
      myParty,
      gubernatorialActions: officeState?.gubernatorialActions ?? 0,
      actionCost: GOVERNOR_ENDORSEMENT_ACTION_COST,
      states: states.map((s) => ({ id: s._id, name: s.name })),
      selectedState: selectedState || null,
      activeEndorsements: activeEndorsements.map((e) => ({
        _id: e._id!.toString(),
        electionId: e.electionId.toString(),
        candidateId: e.candidateId.toString(),
        candidateName: e.candidateName,
        targetStateId: e.targetStateId,
      })),
      availableRaces,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
