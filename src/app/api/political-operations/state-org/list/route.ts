import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { getGameTime } from "@/lib/time/gameTime";
import {
  presenceBuiltThisTurn,
  presenceSpendThisTurn,
} from "@/lib/campaigns/presenceBuiltThisTurn";
import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError } from "@/lib/api/errors";
import { loadUsPoliticalStateIds } from "@/lib/countries/us/politicalHome";
import { getPartyHex } from "@/lib/utils/politics";
import { resolvePresenceSubject } from "@/lib/campaigns/statePresenceAccess";
import { loadRacePresence } from "@/lib/politicalOperations/racePresence";
import { loadCampaignFxRate } from "@/lib/currency/campaignFxRate";
import { statePresenceNextCost } from "@/lib/campaigns/statePresenceCost";
import type { CharacterStateOrg } from "@/lib/db/types/characterStateOrg";
import type { PoliticalParty } from "@/lib/db/types/party";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { characterStateOrgCollection } from "@/lib/db/repositories/characterStateOrg";

/**
 * GET /api/political-operations/state-org/list
 *
 * Returns the authenticated US character's per-state Campaign Presence levels for every
 * political US state or territory (level 0 included). Consumed by the State
 * Organization tab.
 *
 * Non-US characters receive public candidate levels only, in read-only mode.
 * Auth: requireAuthWithCharacter
 * Errors: 401, 403
 */
async function handleGET(request?: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const db = await getDb();

    // `?campaignId=` reads the same screen for a campaign's candidate: the
    // candidate's own account or an appointed manager gets the ticket's rows,
    // priced in the candidate's currency, and may build them.
    const campaignId = request ? new URL(request.url).searchParams.get("campaignId") : null;
    const character = campaignId
      ? (
          await resolvePresenceSubject(db, {
            campaignId,
            userId: auth.user.userId,
            activeCharacterId: auth.user.character._id,
          })
        ).candidate
      : auth.user.character;
    if (!countryHasFeature("stateOrganisations", character.countryId)) {
      const [{ residentPoliticalIds }, racePresence] = await Promise.all([
        loadUsPoliticalStateIds(db),
        loadRacePresence(db, character._id),
      ]);
      return NextResponse.json({
        canBuild: false,
        states: [...residentPoliticalIds].sort().map((stateId) => ({
          stateId,
          level: 0,
          totalInvested: 0,
          nextCost: 0,
          updatedAt: null,
        })),
        racePresence,
      });
    }

    const { residentPoliticalIds, preset } = await loadUsPoliticalStateIds(db);
    const [rows, party, racePresence, fxRate] = await Promise.all([
      characterStateOrgCollection(db).find({ characterId: character._id }).toArray(),
      // Look up the character's party doc so custom-party hex colors flow
      // through to the map. Falls back to the canonical getPartyHex default
      // (blue / red / grey) when the doc is missing or the party is the
      // sentinel "independent".
      character.party && character.party !== "independent"
        ? politicalPartiesCollection(db).findOne(
            { countryId: "US", sequentialId: Number(character.party) },
            { projection: { color: 1, name: 1, abbreviation: 1 } }
          )
        : Promise.resolve(null),
      // Every candidate in the live presidential race, so the map can show the
      // contested ground and not just the viewer's own investment.
      loadRacePresence(db, character._id),
      // Priced server-side and handed back converted, so no screen has to know
      // that `stateOrgLevelCost` is anchor-denominated.
      loadCampaignFxRate(db, character, preset),
    ]);
    const gameTime = await getGameTime();
    const byState = new Map(rows.map((r) => [r.stateId, r]));

    const states = [...residentPoliticalIds].sort();
    const result = states.map((stateId) => {
      const row = byState.get(stateId);
      const level = row?.level ?? 0;
      return {
        stateId,
        level,
        totalInvested: row?.totalInvested ?? 0,
        updatedAt: row?.updatedAt ?? null,
        spentThisTurn: presenceSpendThisTurn(row, gameTime.lastTurnProcessed),
        builtThisTurn: presenceBuiltThisTurn(
          row?.lastBuildAt ?? row?.updatedAt,
          gameTime.lastTurnProcessed
        ),
        /** Cost of the NEXT level here, in the campaign's own currency. */
        nextCost: statePresenceNextCost(level, fxRate),
      };
    });

    const partyHex = getPartyHex(
      party?.abbreviation ?? character.party ?? "independent",
      party?.color
    );

    return NextResponse.json({
      canBuild: true,
      states: result,
      /**
       * Anchor to the viewer's own currency. Rows already carry a converted
       * `nextCost`; this is for pricing a level the response did not enumerate,
       * such as another candidate's, through the same helper.
       */
      fxRate,
      racePresence,
      homeState: character.homeState ?? null,
      partyHex,
      partyName: party?.name ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
