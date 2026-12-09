/**
 * GET  /api/country/cn/legislature/npcsc-chair
 *   Returns current Chairman of the NPC Standing Committee, active election
 *   (24h window), and open nominations. Auto-resolves an expired-but-not-yet-
 *   resolved election (mirrors the US Speaker / DE Bundestagspräsident GET).
 *
 * POST /api/country/cn/legislature/npcsc-chair
 *   Actions: declare | withdraw | vote | start_election (admin) | force_end (admin).
 *
 * Mirror of `/api/country/de/legislature/bundestagspraesident` for the CN NPC —
 * same 24h voting window, same plurality-winner rule, `any-seated` eligibility
 * (every party with at least one NPC seat). NPPs do not participate.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getPartyMap } from "@/lib/db/partyMap";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { getAuthUser } from "@/lib/auth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getNpcComposition } from "@/lib/congress/npcComposition";
import { resolveNpcscChairElection } from "@/lib/congress/npcscChair/resolveElection";
import { handleNpcscChairAction } from "@/lib/congress/npcscChair/actions";
import { getGameTime } from "@/lib/time/gameTime";
import { isLeadershipElectionClosed } from "@/lib/congress/leadershipElections";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import {
  buildChamberLeadershipContext,
  describeEligibility,
  isPartyEligible,
  POLICY_BY_ROLE,
} from "@/lib/congress/leadership/rolePolicy";
import type { Character } from "@/lib/db/types/character";
import type {
  NpcscChairElection,
  NpcscChairNomination,
  CongressLeader,
} from "@/lib/db/types/leadership";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { npcscChairNominationsCollection } from "@/lib/db/repositories/npcscChairNominations";
import { npcscChairElectionsCollection } from "@/lib/db/repositories/npcscChairElections";

const npcscChairActionSchema = z.object({
  action: z.enum(["declare", "withdraw", "vote", "start_election", "force_end"]),
  nominationId: z.string().optional(),
});

// GET — Returns current NPCSC Chairman, election state, and nominations.
// Auth: public
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase();
    if (!countryHasFeature("cnApi", countryId) || !COUNTRY_CONFIGS.CN) {
      return errorResponse(400, "NPCSC Chairman endpoint is CN-only");
    }
    const db = await getDb();
    const partyMap = await getPartyMap(db, "CN");
    const npc = await getNpcComposition(db, partyMap);
    const authUser = await getAuthUser().catch(() => null);

    // Look up the viewer's character — votes are keyed by `character._id`
    // (see actions.ts), so we need the character's id to read back myVote. Also
    // surfaces viewer identity/eligibility to the panel without a separate call.
    let myCharacterId: string | null = null;
    let myParty: string | null = null;
    let isSittingDelegate = false;
    if (authUser) {
      const char = await charactersCollection(db).findOne(
        { userId: new ObjectId(authUser.userId) },
        { projection: { _id: 1, party: 1 } }
      );
      if (char) {
        myCharacterId = char._id.toString();
        myParty = char.party ?? null;
        const official = await electedOfficialsCollection(db).findOne({
          characterId: char._id,
          officeType: "npcDelegate",
          countryId: "CN",
        });
        isSittingDelegate = !!official;
      }
    }

    // Auto-resolve an expired election before responding (parity with US Speaker GET).
    const electionDoc = await npcscChairElectionsCollection(db).findOne({ _id: "current" });
    if (electionDoc?.status === "voting") {
      const gameTime = await getGameTime();
      if (isLeadershipElectionClosed(electionDoc, gameTime.currentTurn, gameTime.effectiveNow)) {
        await resolveNpcscChairElection(db, partyMap);
      }
    }

    const [leader, election, nominations] = await Promise.all([
      congressLeadersCollection(db).findOne({ role: "chair_npcsc" }),
      npcscChairElectionsCollection(db).findOne({ _id: "current" }),
      npcscChairNominationsCollection(db)
        .find({ status: { $in: ["open", "voting"] } })
        .sort({ votesFor: -1 })
        .toArray(),
    ]);

    const policy = POLICY_BY_ROLE.chair_npcsc;
    const chamberCtx = buildChamberLeadershipContext({
      composition: npc.composition,
      majorityParty: npc.majorityParty,
      majorityBloc: npc.majorityBloc,
    });
    const canRun = myParty != null && isPartyEligible(policy, myParty, chamberCtx);
    const eligibilityLabel = describeEligibility(policy, chamberCtx);

    // Characters store `party` as the country's party sequentialId; resolve it
    // to the party's abbreviation so the panel shows a country-appropriate label.
    const resolvePartyLabel = (party: string | null | undefined): string | null => {
      if (!party) return null;
      const p = partyMap.get(party);
      return p?.abbreviation ?? p?.name ?? party;
    };

    const leaderCharacter = leader?.characterId
      ? await charactersCollection(db).findOne(
          { _id: leader.characterId },
          { projection: { sequentialId: 1, avatarUrl: 1 } }
        )
      : null;

    return NextResponse.json({
      leader: leader
        ? {
            characterId: leader.characterId?.toString() ?? null,
            characterName: leader.characterName,
            avatarUrl: leaderCharacter?.avatarUrl,
            profileHref: leaderCharacter
              ? `/character/${leaderCharacter.sequentialId ?? leaderCharacter._id}`
              : undefined,
            party: resolvePartyLabel(leader.party),
          }
        : null,
      election: election
        ? {
            status: election.status,
            startedAt: election.startedAt,
            endsAt: election.endsAt,
            endsOnTurn: election.endsOnTurn ?? null,
          }
        : null,
      nominations: nominations.map((n) => ({
        _id: n._id.toString(),
        nomineeId: n.nomineeId.toString(),
        nomineeName: n.nomineeName,
        nomineeParty: resolvePartyLabel(n.nomineeParty),
        votesFor: n.votesFor,
        status: n.status,
        myVote: myCharacterId ? (n.votes?.[myCharacterId] ?? null) : null,
      })),
      canRun,
      eligibilityLabel,
      viewer: {
        characterId: myCharacterId,
        party: myParty,
        isSittingDelegate,
        isAdmin: authUser?.isAdmin ?? false,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST — declare | withdraw | vote | start_election | force_end
// Auth: requireBasicAuth
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase();
    if (!countryHasFeature("cnApi", countryId) || !COUNTRY_CONFIGS.CN) {
      return errorResponse(400, "NPCSC Chairman endpoint is CN-only");
    }

    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/legislature/npcsc-chair:${auth.user.userId}`,
      30,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, npcscChairActionSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { action, nominationId } = parsed.data;

    const db = await getDb();
    const partyMap = await getPartyMap(db, "CN");
    const npc = await getNpcComposition(db, partyMap);

    const result = await handleNpcscChairAction({
      db,
      partyMap,
      npc,
      authUser: {
        userId: auth.user.userId.toString(),
        isAdmin: auth.user.isAdmin ?? false,
      },
      action,
      nominationId,
    });

    if (!result.success) {
      return errorResponse(result.status, result.error);
    }
    return NextResponse.json({ message: result.message });
  } catch (error) {
    return handleRouteError(error);
  }
}
