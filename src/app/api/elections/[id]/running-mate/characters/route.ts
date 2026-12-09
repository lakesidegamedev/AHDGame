/**
 * GET /api/elections/[id]/running-mate/characters
 * List characters available as running mate (for presidential candidates).
 * Excludes current President. Requires caller to be a candidate in the election.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { User } from "@/lib/db/types/user";
import { isHexObjectIdString } from "@/lib/utils/objectIdHex";
import { COUNTRY_CONFIGS, getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getExecutiveOfficialFilter } from "@/lib/elections/executiveOfficeFilters";
import { hasReachedExecutiveTermLimit } from "@/lib/elections/executiveTermLimits";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { usersCollection } from "@/lib/db/repositories/users";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * Determines if the given ID is a seatId (e.g., "US-president") or an ObjectId.
 */
function isSeatId(id: string): boolean {
  if (isHexObjectIdString(id)) return false;
  const parts = id.split("-");
  if (parts.length < 2) return false;
  if (!/^[A-Z]{2}$/i.test(parts[0])) return false;
  return true;
}

// GET /api/elections/[id]/running-mate/characters — Returns characters eligible to be selected as a presidential running mate.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const { user } = auth;
    const character = user.character;

    const { id: electionId } = await params;

    const db = await getDb();

    // Resolve election by seatId or ObjectId
    let election: Election | null = null;
    if (isSeatId(electionId)) {
      election = await electionsCollection(db).findOne({
        seatId: electionId,
        status: { $in: ["active", "upcoming"] },
      });
    } else {
      let electionObjectId: ObjectId;
      try {
        electionObjectId = new ObjectId(electionId);
      } catch {
        return errorResponse(400, "Invalid election ID");
      }
      election = await electionsCollection(db).findOne({ _id: electionObjectId });
    }
    if (!election || election.electionType !== "president") {
      return errorResponse(400, "Not a presidential election");
    }

    const myCandidate = await electionCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: character._id,
      status: "active",
    });
    if (!myCandidate) {
      return errorResponse(403, "You are not a candidate in this election");
    }

    const electionCountry = (election.countryId ?? COUNTRY_CONFIGS.US.id) as CountryId;
    const countryConfig = getCountryConfig(electionCountry);
    const currentPresident = await electedOfficialsCollection(db).findOne({
      ...getExecutiveOfficialFilter(electionCountry, "president"),
      characterId: { $ne: null },
    });
    const presidentCharId = currentPresident?.characterId?.toString() ?? null;

    const characters = await charactersCollection(db)
      .find({
        userId: { $exists: true },
        federationPendingResidenceId: { $exists: false },
        $or: [{ countryId: electionCountry }, { countryId: { $exists: false } }],
      })
      .project({
        _id: 1,
        userId: 1,
        name: 1,
        party: 1,
        homeState: 1,
        careerHistory: 1,
        countryId: 1,
        executiveTermsServed: 1,
        federationPendingResidenceId: 1,
      })
      .sort({ name: 1 })
      .toArray();

    const userIds = characters.map((c) => c.userId).filter(Boolean);
    const [users, parties, activeCandidates] = await Promise.all([
      userIds.length > 0
        ? usersCollection(db)
            .find({ _id: { $in: userIds } })
            .toArray()
        : [],
      politicalPartiesCollection(db)
        .find({ countryId: electionCountry })
        .project<Pick<PoliticalParty, "_id" | "countryId" | "sequentialId" | "name" | "color">>({
          _id: 1,
          countryId: 1,
          sequentialId: 1,
          name: 1,
          color: 1,
        })
        .toArray(),
      electionCandidatesCollection(db)
        // Suspended candidates (who dropped out to endorse) remain eligible as a
        // running mate — only genuinely-active candidates in this race are excluded.
        .find({
          electionId: election._id,
          status: "active",
          campaignSuspended: { $ne: true },
          characterId: { $exists: true },
        })
        .project({ characterId: 1 })
        .toArray(),
    ]);
    const eligibleUserIds = new Set(users.filter((u) => !u.isBanned).map((u) => u._id.toString()));
    const activeCandidateCharacterIds = new Set(
      activeCandidates
        .map((candidate) => candidate.characterId?.toString())
        .filter((candidateId): candidateId is string => Boolean(candidateId))
    );
    const partyMap = new Map(parties.map((p) => [`${p.countryId ?? "US"}_${p.sequentialId}`, p]));

    const list = characters
      .filter((c) => {
        if (c.federationPendingResidenceId !== undefined) return false;
        if (c._id.toString() === presidentCharId) return false;
        if (c._id.equals(character._id)) return false;
        if (!eligibleUserIds.has(c.userId?.toString() ?? "")) return false;
        if (activeCandidateCharacterIds.has(c._id.toString())) return false;
        // For non-US elections, exclude characters without countryId (legacy US characters)
        if (electionCountry !== COUNTRY_CONFIGS.US.id && !c.countryId) return false;
        if (
          countryConfig.executiveTermLimit?.blocksRunningMateSelection &&
          hasReachedExecutiveTermLimit(c, electionCountry)
        ) {
          return false;
        }
        return true;
      })
      .map((c) => {
        const charCountry = c.countryId ?? COUNTRY_CONFIGS.US.id;
        const partyKey = `${charCountry}_${c.party}`;
        const party = partyMap.get(partyKey);
        return {
          id: c._id.toString(),
          name: c.name,
          party: c.party,
          // Human-readable party name for display. `party` above stays the raw
          // key (sequential id) used for filtering + PartyLogo lookup; countries
          // store it as a numeric id (e.g. "6"), so the bare key isn't showable.
          partyName: party?.name ?? null,
          homeState: c.homeState,
          partyColor: party?.color ?? null,
          countryId: charCountry,
        };
      });

    return NextResponse.json({ characters: list });
  } catch (error) {
    return handleRouteError(error);
  }
}
