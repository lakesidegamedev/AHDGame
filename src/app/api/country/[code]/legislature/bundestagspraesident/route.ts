/**
 * GET  /api/country/de/legislature/bundestagspraesident
 *   Returns current Bundestagspräsident, active election (24h window),
 *   and open nominations. Auto-resolves an expired-but-not-yet-resolved
 *   election (mirrors the US Speaker GET behavior).
 *
 * POST /api/country/de/legislature/bundestagspraesident
 *   Actions: declare | withdraw | vote | start_election (admin) | force_end (admin).
 *
 * Mirror of `/api/congress/speaker` for the DE Bundestag — same 24h voting
 * window, same plurality-winner rule, same majority-bloc eligibility. NPPs
 * do not participate.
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
import { getBundestagComposition } from "@/lib/congress/bundestagComposition";
import { resolveBundestagspraesidentElection } from "@/lib/congress/bundestagspraesident/resolveElection";
import { handleBundestagspraesidentAction } from "@/lib/congress/bundestagspraesident/actions";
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
  BundestagspraesidentElection,
  BundestagspraesidentNomination,
  CongressLeader,
} from "@/lib/db/types/leadership";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { bundestagspraesidentNominationsCollection } from "@/lib/db/repositories/bundestagspraesidentNominations";
import { bundestagspraesidentElectionsCollection } from "@/lib/db/repositories/bundestagspraesidentElections";

const bundestagspraesidentActionSchema = z.object({
  action: z.enum(["declare", "withdraw", "vote", "start_election", "force_end"]),
  nominationId: z.string().optional(),
});

// GET — Returns current Bundestagspräsident, election state, and nominations.
// Auth: public
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase();
    if (!countryHasFeature("deApi", countryId) || !COUNTRY_CONFIGS.DE) {
      return errorResponse(400, "Bundestagspräsident endpoint is DE-only");
    }
    const db = await getDb();
    const partyMap = await getPartyMap(db, "DE");
    const bundestag = await getBundestagComposition(db, partyMap);
    const authUser = await getAuthUser().catch(() => null);

    // Votes are keyed by `character._id`, so we need the character id to read
    // back myVote. Also surfaced to the panel so it can skip a separate /api/auth/me call.
    let myCharacterId: string | null = null;
    let myParty: string | null = null;
    let isSittingMdB = false;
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
          officeType: "bundestag",
          countryId: "DE",
        });
        isSittingMdB = !!official;
      }
    }

    // Auto-resolve an expired election before responding (parity with US Speaker GET).
    const electionDoc = await bundestagspraesidentElectionsCollection(db).findOne({
      _id: "current",
    });
    if (electionDoc?.status === "voting") {
      const gameTime = await getGameTime();
      if (isLeadershipElectionClosed(electionDoc, gameTime.currentTurn, gameTime.effectiveNow)) {
        await resolveBundestagspraesidentElection(db, partyMap);
      }
    }

    const [leader, election, nominations] = await Promise.all([
      congressLeadersCollection(db).findOne({ role: "speaker_of_the_bundestag" }),
      bundestagspraesidentElectionsCollection(db).findOne({ _id: "current" }),
      bundestagspraesidentNominationsCollection(db)
        .find({ status: { $in: ["open", "voting"] } })
        .sort({ votesFor: -1 })
        .toArray(),
    ]);

    // Characters store `party` as the country's party sequentialId (e.g. "2"),
    // not a slug. Resolve it to the party's abbreviation (CDU/SPD/…) so the
    // panel shows a country-appropriate label instead of a bare number.
    const resolvePartyLabel = (party: string | null | undefined): string | null => {
      if (!party) return null;
      const p = partyMap.get(party);
      return p?.abbreviation ?? p?.name ?? party;
    };

    const policy = POLICY_BY_ROLE.speaker_of_the_bundestag;
    const chamberCtx = buildChamberLeadershipContext({
      composition: bundestag.composition,
      majorityParty: bundestag.majorityParty,
      majorityBloc: bundestag.majorityBloc,
    });
    const canRunForBundestagspraesident =
      myParty != null && isPartyEligible(policy, myParty, chamberCtx);
    const eligibilityLabel = describeEligibility(policy, chamberCtx);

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
      canRunForBundestagspraesident,
      eligibilityLabel,
      viewer: {
        characterId: myCharacterId,
        party: myParty,
        isSittingMdB,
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
    if (!countryHasFeature("deApi", countryId) || !COUNTRY_CONFIGS.DE) {
      return errorResponse(400, "Bundestagspräsident endpoint is DE-only");
    }

    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/legislature/bundestagspraesident:${auth.user.userId}`,
      30,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, bundestagspraesidentActionSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { action, nominationId } = parsed.data;

    const db = await getDb();
    const partyMap = await getPartyMap(db, "DE");
    const bundestag = await getBundestagComposition(db, partyMap);

    const result = await handleBundestagspraesidentAction({
      db,
      partyMap,
      bundestag,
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
