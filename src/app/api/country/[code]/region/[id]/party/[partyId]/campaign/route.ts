import {
  campaignCanadianRiding,
  CanadianRidingCampaignError,
} from "@/lib/countries/ca/campaignRiding";
import type { Db, ObjectId } from "mongodb";
import type { AuthUserWithCharacter } from "@/lib/auth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { ApiError, conflict, handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { withSessionDb } from "@/lib/db/sessionDb";
import { getGameStateCore } from "@/lib/gameState";
import { spendPoliticalStrength } from "@/lib/parties/commands/spendPoliticalStrength";
import { findPartyBySequentialId, getPartyIdString } from "@/lib/db/partyLookup";
import { canSpendOnStateParty } from "@/lib/parties/access";
import {
  applyCampaignBoost,
  CAMPAIGN_BASE_PS_COST,
  CAMPAIGN_BOOST_PER_ACTION,
  CAMPAIGN_SELF_EFFICIENCY,
  CAMPAIGN_ALLY_EFFICIENCY,
} from "@/lib/redistricting/campaignBoost";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { congressionalDistrictsCollection } from "@/lib/db/repositories/congressionalDistricts";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";

const BodySchema = z.object({
  districtIndex: z.number().int().min(1),
  electionId: z.string().min(1).max(64).optional(),
  ridingId: z.string().max(64).optional(),
  planVersion: z.string().max(16).optional(),
});

async function requireCampaignParty(
  db: Db,
  countryId: CountryId,
  stateId: string,
  partyId: string,
  user: AuthUserWithCharacter
): Promise<string> {
  const party = await findPartyBySequentialId(db, partyId, countryId);
  if (!party) throw new ApiError(404, "Party not found");

  const canonicalPartyId = getPartyIdString(party);
  const spo = await statePartyOrgCollection(db).findOne({
    countryId,
    stateId,
    partyId: canonicalPartyId,
  });
  if (!canSpendOnStateParty(party, spo, user)) {
    const regionLabel = formatRaceRegion(stateId, countryId);
    throw new ApiError(
      403,
      `Campaigning for ${party.name} draws on its party organisation, so it is limited to its officers. You need to be its chair, vice chair or campaigner in ${regionLabel}, or hold one of those roles nationally. A party leader can appoint you from the party's management page.`
    );
  }
  return canonicalPartyId;
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ code: string; id: string; partyId: string }> }
) {
  try {
    const { code, id, partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    const stateId = id.toUpperCase();
    if (!(countryId in COUNTRY_CONFIGS)) {
      return errorResponse(400, "Unknown country");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const character = auth.user.character;

    const parsed = await parseJsonBody(req, BodySchema);
    if (!parsed.success)
      return errorResponse(parsed.status, parsed.status === 400 ? "Invalid body" : parsed.error);
    const { districtIndex } = parsed.data;
    const db = await getDb();
    const now = new Date();

    if (countryId === COUNTRY_CONFIGS.CA.id) {
      const canonicalPartyId = await requireCampaignParty(
        db,
        countryId,
        stateId,
        partyId,
        auth.user
      );
      const { electionId, ridingId, planVersion } = parsed.data;
      if (!electionId || !ridingId || !planVersion)
        return errorResponse(400, "Choose a riding and election from the current map");
      try {
        return NextResponse.json(
          await campaignCanadianRiding(db, {
            stateId,
            partyId: canonicalPartyId,
            characterId: character._id,
            districtIndex,
            electionId,
            ridingId,
            planVersion,
            now,
          })
        );
      } catch (error) {
        if (error instanceof CanadianRidingCampaignError) return errorResponse(400, error.message);
        throw error;
      }
    }

    // A retry must keep the original race even if another race opens.
    let targetElectionId: ObjectId | undefined;
    const result = await withSessionDb(db, async (tx) => {
      const canonicalPartyId = await requireCampaignParty(
        tx,
        countryId,
        stateId,
        partyId,
        auth.user
      );
      const openRace = {
        countryId,
        state: stateId,
        electionType: "house" as const,
        status: { $in: ["active", "upcoming"] as const },
        resolving: { $ne: true },
      };
      const elections = electionsCollection(tx);
      const election = await elections.findOne(
        targetElectionId ? { ...openRace, _id: targetElectionId } : openRace
      );
      if (!election) {
        if (targetElectionId) throw conflict("Race is no longer open");
        throw new ApiError(400, "No active House race here");
      }
      targetElectionId = election._id;

      const district = await congressionalDistrictsCollection(tx).findOne(
        { countryId, stateId, index: districtIndex },
        { projection: { _id: 1 } }
      );
      if (!district) throw new ApiError(400, "District does not exist");

      const isCandidate = await electionCandidatesCollection(tx).findOne({
        electionId: election._id,
        characterId: character._id,
        status: "active",
      });
      const efficiency = isCandidate ? CAMPAIGN_SELF_EFFICIENCY : CAMPAIGN_ALLY_EFFICIENCY;
      const gs = await getGameStateCore(tx);
      const spend = await spendPoliticalStrength(
        {
          countryId,
          partyId: canonicalPartyId,
          scope: "state",
          stateId,
          baseCost: CAMPAIGN_BASE_PS_COST,
          action: "campaign-here",
          now,
          turn: gs?.currentTurn ?? 0,
        },
        tx
      );
      if (!spend.ok) {
        throw new ApiError(
          400,
          spend.reason === "insufficient-ps" ? "Insufficient political strength" : spend.reason
        );
      }

      const key = `districtCampaignBoosts.${districtIndex}.${canonicalPartyId}`;
      const current =
        election.districtCampaignBoosts?.[String(districtIndex)]?.[canonicalPartyId] ?? 0;
      const boost = applyCampaignBoost(current, CAMPAIGN_BOOST_PER_ACTION * efficiency);
      const changed = await elections.updateOne(
        { _id: election._id, ...openRace },
        { $set: { [key]: boost, updatedAt: now } }
      );
      if (changed.matchedCount !== 1) throw conflict("Race is no longer open");
      return { ok: true, boost, psCost: spend.effectiveCost, efficiency };
    });

    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
