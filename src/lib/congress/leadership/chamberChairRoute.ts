import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getPartyMap } from "@/lib/db/partyMap";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { getAuthUser } from "@/lib/auth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getGameTime } from "@/lib/time/gameTime";
import { isLeadershipElectionClosed } from "@/lib/congress/leadershipElections";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  buildChamberLeadershipContext,
  describeEligibility,
  isPartyEligible,
  POLICY_BY_ROLE,
} from "@/lib/congress/leadership/rolePolicy";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";

export const chamberChairActionSchema = z.object({
  action: z.enum(["declare", "withdraw", "vote", "start_election", "force_end"]),
  nominationId: z.string().optional(),
});

export type ChamberChairActionInput = z.infer<typeof chamberChairActionSchema>;

export type ChamberCompositionSummary = Parameters<typeof buildChamberLeadershipContext>[0];

export interface ChamberElectionDoc {
  status: string;
  startedAt: Date | string;
  endsAt?: Date | string | null;
  endsOnTurn?: number | null;
  endsAtTurn?: number | null;
}

export interface ChamberNominationDoc {
  _id: ObjectId;
  nomineeId: ObjectId;
  nomineeName: string;
  nomineeParty?: string | null;
  votesFor: number;
  status: string;
  votes?: Record<string, unknown>;
}

export interface ChamberChairRouteConfig<TComp extends ChamberCompositionSummary> {
  feature: "deApi" | "cnApi";
  countryId: CountryId;
  wrongCountryMessage: string;
  officeType: "bundestag" | "npcDelegate";
  viewerSittingField: "isSittingMdB" | "isSittingDelegate";
  roleKey: "speaker_of_the_bundestag" | "chair_npcsc" | "chair_cppcc";
  canRunField: "canRunForBundestagspraesident" | "canRun";
  includeLeaderProfile: boolean;
  rateLimitPrefix: string;
  getComposition: (db: Db, partyMap: Awaited<ReturnType<typeof getPartyMap>>) => Promise<TComp>;
  getElection: (db: Db) => Promise<ChamberElectionDoc | null>;
  getNominations: (db: Db) => Promise<ChamberNominationDoc[]>;
  resolveElection: (db: Db, partyMap: Awaited<ReturnType<typeof getPartyMap>>) => Promise<unknown>;
  handleAction: (args: {
    db: Db;
    partyMap: Awaited<ReturnType<typeof getPartyMap>>;
    compositionData: TComp;
    authUser: { userId: string; isAdmin: boolean };
    action: ChamberChairActionInput["action"];
    nominationId?: string;
  }) => Promise<
    { success: true; message: string } | { success: false; status: number; error: string }
  >;
}

function validateChamberCountry<TComp extends ChamberCompositionSummary>(
  code: string,
  config: ChamberChairRouteConfig<TComp>
): NextResponse | null {
  const upper = code.toUpperCase();
  if (!countryHasFeature(config.feature, upper) || !COUNTRY_CONFIGS[config.countryId]) {
    return errorResponse(400, config.wrongCountryMessage);
  }
  return null;
}

/**
 * Shared GET handler for single-chamber leadership chair routes (Bundestagspräsident, NPCSC Chair, CPPCC Chair).
 */
export async function handleChamberChairGet<TComp extends ChamberCompositionSummary>(
  code: string,
  config: ChamberChairRouteConfig<TComp>
): Promise<NextResponse> {
  try {
    const mismatch = validateChamberCountry(code, config);
    if (mismatch) return mismatch;

    const db = await getDb();
    const partyMap = await getPartyMap(db, config.countryId);
    const compositionData = await config.getComposition(db, partyMap);
    const authUser = await getAuthUser().catch(() => null);

    let myCharacterId: string | null = null;
    let myParty: string | null = null;
    let isSittingMember = false;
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
          officeType: config.officeType,
          countryId: config.countryId,
        });
        isSittingMember = !!official;
      }
    }

    const electionDoc = await config.getElection(db);
    if (electionDoc?.status === "voting") {
      const gameTime = await getGameTime();
      if (
        isLeadershipElectionClosed(
          electionDoc as Parameters<typeof isLeadershipElectionClosed>[0],
          gameTime.currentTurn,
          gameTime.effectiveNow
        )
      ) {
        await config.resolveElection(db, partyMap);
      }
    }

    const [leader, election, nominations] = await Promise.all([
      congressLeadersCollection(db).findOne({ role: config.roleKey }),
      config.getElection(db),
      config.getNominations(db),
    ]);

    const policy = POLICY_BY_ROLE[config.roleKey];
    const chamberCtx = buildChamberLeadershipContext({
      composition: compositionData.composition,
      majorityParty: compositionData.majorityParty,
      majorityBloc: compositionData.majorityBloc,
    });
    const canRun = myParty != null && isPartyEligible(policy, myParty, chamberCtx);
    const eligibilityLabel = describeEligibility(policy, chamberCtx);

    const resolvePartyLabel = (party: string | null | undefined): string | null => {
      if (!party) return null;
      const p = partyMap.get(party);
      return p?.abbreviation ?? p?.name ?? party;
    };

    const leaderCharacter =
      config.includeLeaderProfile && leader?.characterId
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
            ...(config.includeLeaderProfile
              ? {
                  avatarUrl: leaderCharacter?.avatarUrl,
                  profileHref: leaderCharacter
                    ? `/character/${leaderCharacter.sequentialId ?? leaderCharacter._id}`
                    : undefined,
                }
              : {}),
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
      [config.canRunField]: canRun,
      eligibilityLabel,
      viewer: {
        characterId: myCharacterId,
        party: myParty,
        [config.viewerSittingField]: isSittingMember,
        isAdmin: authUser?.isAdmin ?? false,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

/**
 * Shared POST handler for single-chamber leadership chair routes.
 */
export async function handleChamberChairPost<TComp extends ChamberCompositionSummary>(
  request: Request,
  code: string,
  config: ChamberChairRouteConfig<TComp>
): Promise<NextResponse> {
  try {
    const mismatch = validateChamberCountry(code, config);
    if (mismatch) return mismatch;

    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`${config.rateLimitPrefix}:${auth.user.userId}`, 30, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, chamberChairActionSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { action, nominationId } = parsed.data;

    const db = await getDb();
    const partyMap = await getPartyMap(db, config.countryId);
    const compositionData = await config.getComposition(db, partyMap);

    const result = await config.handleAction({
      db,
      partyMap,
      compositionData,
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
