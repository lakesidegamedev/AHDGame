/**
 * POST /api/character/relocate
 *
 * Relocate character to a new state/region.
 * - Regional political capital (politicalInfluence, donorBaseLevel, groupFavorability) always resets to 0.
 * - nationalInfluence resets on country change; party/partyInfluence also reset on a move outside the party's live frontier.
 * - Active candidacies are auto-withdrawn.
 * - State/region-bound offices auto-resign; country-scoped offices resign only on country change. CEO always resigns (unless NatCorp same-country); central-bank chair resigns on country change only.
 * - Appends a "relocated" entry to careerHistory.
 *
 * Blocked when:
 *   - target missing or equals current homeState
 *   - within 72-turn cooldown since lastRelocatedTurn/lastRelocatedAt
 *   - destination country not enabledForPlayers (admins bypass)
 *   - destination country full, Global worlds only (admins bypass)
 */

import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { z } from "zod";
import { getActiveCandidacySummary } from "@/lib/character/relocationCampaigns";
import { CountryFullError, performRelocation } from "@/lib/character/performRelocation";
import { relocationLeavesParty, PARTY_DEPARTURE_WARNING } from "@/lib/character/relocationParty";
import { getPartyFrontier } from "@/lib/parties/partyFrontier";
import { PartyTerritoryError } from "@/lib/parties/relocationTerritory";
import { withPartyTerritoryMutation } from "@/lib/parties/territoryMutation";
import { getCountryAccess } from "@/lib/countryAccess";
import { getGameStateCore } from "@/lib/gameState";
import { COUNTRY_FULL_CODE, loadCountryLimitStatus } from "@/lib/players/countryLimit";
import { getCountryDisplayName, type CountryId } from "@/lib/constants/countries";
import { getGameTime } from "@/lib/time/gameTime";
import { getCorpFxRate, corpLiquidCapitalToAnchor } from "@/lib/currency/corporationCapital";
import { computeCorpRelocationCost } from "@/lib/corporations/relocationCost";
import { previewRelocationBond } from "@/lib/corporations/issueRelocationBond";
import { findActiveResidentCeoCorporation } from "@/lib/corporations/ceoResidency";
import {
  getRelocationCooldownStatus,
  RELOCATION_COOLDOWN_TURNS,
  RELOCATION_COOLDOWN_DAYS,
} from "@/lib/character/relocationCooldown";
import { officeHasStateResidency } from "@/lib/character/officeResignsOnRelocation";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { isUsResidentPoliticalRegion } from "@/lib/elections/statehoodAdmission";
import {
  loadUsPoliticalStateIds,
  unplayableTerritoryHomeError,
} from "@/lib/countries/us/politicalHome";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";

const relocateBodySchema = z.object({
  targetStateId: z.string().min(1, "Target state/region ID required"),
  // Optional for back-compat; if omitted we use the character's current country
  // (in-country relocations only). Required to enable cross-country moves
  // safely against cross-country state-ID collisions.
  targetCountryId: z.string().min(2).max(3).optional(),
  confirmPartyDeparture: z.boolean().optional(),
});

// POST /api/character/relocate — Run the relocation pipeline for the authenticated character.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 429
export async function POST(request: Request) {
  try {
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    const auth = authResult.user;

    if (auth.character.federationPendingResidenceId) {
      return errorResponse(
        409,
        "Choose a playable residence through your federation settlement first."
      );
    }

    const rateLimit = checkRateLimit(`api/character/relocate:${auth.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, relocateBodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const normalizedTarget = parsed.data.targetStateId.trim();
    const targetCountryId = (
      parsed.data.targetCountryId ?? auth.character.countryId
    ).toUpperCase() as import("@/lib/constants/countries").CountryId;

    const db = await getDb();
    return await withPartyTerritoryMutation(
      db,
      [{ countryId: auth.character.countryId ?? "US", partyId: auth.character.party }],
      async () => {
        const targetState = await statesCollection(db).findOne(
          {
            _id: normalizedTarget,
            countryId: targetCountryId,
          },
          { projection: { _id: 1, name: 1, countryId: 1 } }
        );
        if (!targetState) {
          return errorResponse(400, "Invalid target state or region");
        }

        if (countryHasFeature("usApi", targetCountryId)) {
          const { admittedIds, preset } = await loadUsPoliticalStateIds(db);
          if (!isUsResidentPoliticalRegion(normalizedTarget, preset, admittedIds)) {
            return errorResponse(400, unplayableTerritoryHomeError(targetState.name));
          }
        }

        const currentCountryId = auth.character.countryId ?? "US";
        const isChangingCountry = targetState.countryId !== currentCountryId;
        if (!isChangingCountry) {
          const liveRegionCount = await statesCollection(db).countDocuments({
            countryId: currentCountryId,
          });
          if (liveRegionCount <= 1) {
            return errorResponse(
              409,
              "Your country has only one region in this world, so relocation is unavailable."
            );
          }
        }
        if (
          auth.character.homeState === normalizedTarget &&
          currentCountryId === targetState.countryId
        ) {
          return errorResponse(400, "Already in this state/region");
        }

        // Turn-first relocation cooldown (72 turns); legacy Date fallback inside the
        // helper. Game clock used so a paused/drifted real clock can't move it.
        const gameTime = await getGameTime();
        const cooldown = getRelocationCooldownStatus(
          auth.character,
          gameTime.currentTurn,
          gameTime.effectiveNow.getTime(),
          Date.now()
        );
        if (cooldown.onCooldown) {
          return errorResponse(
            429,
            `Relocation cooldown active. You can relocate again in ${cooldown.cooldownRemainingDays} day(s).`,
            { extra: { cooldownRemainingDays: cooldown.cooldownRemainingDays } }
          );
        }

        if (isChangingCountry && auth.isAdmin !== true) {
          const { enabledForPlayers } = await getCountryAccess(targetState.countryId);
          if (!enabledForPlayers) {
            return errorResponse(403, "Relocation to this country is not currently available.");
          }
        }

        const leaveParty = await relocationLeavesParty(db, auth.character, targetState);
        if (leaveParty && !parsed.data.confirmPartyDeparture) {
          return errorResponse(409, PARTY_DEPARTURE_WARNING, {
            extra: { partyDepartureRequired: true },
          });
        }
        const outcome = await performRelocation(db, auth.character, targetState, {
          leaveParty,
          enforceCountryLimit: auth.isAdmin !== true,
        });

        const notes: string[] = [];
        if (outcome.resignedFromOffice) notes.push(`Resigned from ${outcome.resignedFromOffice}.`);
        if (outcome.ceoResignedFrom) notes.push(`Removed as CEO of ${outcome.ceoResignedFrom}.`);
        if (outcome.chairResignedFrom)
          notes.push(`Resigned as central bank chair (${outcome.chairResignedFrom}).`);
        if (outcome.leftPartyName) notes.push(`Left ${outcome.leftPartyName}; now independent.`);
        // A general who moves abroad loses the command, and the move has to say so:
        // it is the one consequence with units and a war attached to it.
        if (outcome.relinquishedCommands.length > 0)
          notes.push(`Gave up command of ${outcome.relinquishedCommands.join(", ")}.`);
        const totalWithdrawals =
          outcome.withdrawnGeneralElections +
          outcome.withdrawnStatePartyElections +
          outcome.withdrawnNationalPartyElections +
          outcome.withdrawnCommitteeElections;
        if (totalWithdrawals > 0)
          notes.push(`Withdrew from ${totalWithdrawals} active candidacy(ies).`);

        // Cooldown begins now (72 turns). Project the end instant from real time so
        // the value the client shows is drift-immune.
        return NextResponse.json({
          success: true,
          message: `Relocated to ${targetState.name}.${notes.length ? " " + notes.join(" ") : ""}`,
          homeState: normalizedTarget,
          homeStateName: targetState.name,
          cooldownUntil: new Date(
            Date.now() + RELOCATION_COOLDOWN_TURNS * MS_PER_TURN
          ).toISOString(),
          resignedFromOffice: outcome.resignedFromOffice,
          ceoResignedFrom: outcome.ceoResignedFrom,
          chairResignedFrom: outcome.chairResignedFrom,
          leftPartyName: outcome.leftPartyName,
          relinquishedCommands: outcome.relinquishedCommands,
          withdrawnGeneralElections: outcome.withdrawnGeneralElections,
          withdrawnStatePartyElections: outcome.withdrawnStatePartyElections,
          withdrawnNationalPartyElections: outcome.withdrawnNationalPartyElections,
          withdrawnCommitteeElections: outcome.withdrawnCommitteeElections,
          countryChanged: outcome.countryChanged,
        });
      },
      auth.character
    );
  } catch (error) {
    if (error instanceof PartyTerritoryError) return errorResponse(409, error.message);
    if (error instanceof CountryFullError) {
      return errorResponse(409, error.message, {
        code: COUNTRY_FULL_CODE,
        extra: { suggestedCountryIds: error.refusal.suggestedCountryIds },
      });
    }
    return handleRouteError(error);
  }
}

// GET /api/character/relocate — Return cooldown status and a preview of the candidacies/roles that will be affected.
// Auth: requireAuthWithCharacter
// Errors: 401
async function handleGET() {
  try {
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    const auth = authResult.user;

    const gameTime = await getGameTime();
    const cooldown = getRelocationCooldownStatus(
      auth.character,
      gameTime.currentTurn,
      gameTime.effectiveNow.getTime(),
      Date.now()
    );
    const onCooldown = cooldown.onCooldown;
    const cooldownRemainingDays = cooldown.cooldownRemainingDays;
    const cooldownUntil = cooldown.cooldownUntil;

    const db = await getDb();
    const characterId = auth.character._id;
    const hasParty = !!auth.character.party && auth.character.party !== "independent";
    const partyReach = hasParty
      ? await getPartyFrontier(db, auth.character.countryId ?? "US", auth.character.party)
      : null;

    const candidacies = await getActiveCandidacySummary(db, characterId);

    // Administrators can move into a full country, so they see no closed ones.
    const limit =
      auth.isAdmin === true ? null : await loadCountryLimitStatus(db, gameTime.effectiveNow);
    const countryLimit =
      limit && limit.closed.length > 0
        ? {
            closed: limit.closed.map((id) => ({
              id,
              name: getCountryDisplayName(id as CountryId, limit.preset),
              sharePercent: limit.limits[id].sharePercent,
            })),
            suggested: limit.suggested.map((id) =>
              getCountryDisplayName(id as CountryId, limit.preset)
            ),
          }
        : null;

    const ceoCorp = await findActiveResidentCeoCorporation(
      db,
      characterId,
      auth.character.homeState
    );

    let corpRelocation: {
      corpId: string;
      corpName: string;
      currentHqState: string;
      currentCountryId: string;
      isImperialCeo: boolean;
      marketCap: number;
      liquidCapitalAnchor: number;
      bondCooldownTurnsRemaining: number | null;
      bondLeverageAvailable: number;
    } | null = null;

    if (ceoCorp) {
      const gameState = await getGameStateCore();
      const currentTurn = gameState?.currentTurn ?? 1;
      const corpFxRate = await getCorpFxRate(db, ceoCorp);
      const liquidAnchor = corpLiquidCapitalToAnchor(ceoCorp.liquidCapital, ceoCorp, corpFxRate);
      // Use in-country cost as the base preview; the UI doubles when the
      // target country differs from the corp's home country.
      // baseMarketCap is ₳; pass corpFxRate so JPY/GBP corps are normalized.
      const { baseMarketCap } = computeCorpRelocationCost(ceoCorp, ceoCorp.countryId, corpFxRate);
      // Preview bond capacity using a 1-unit hypothetical cost so the
      // leverage/availability numbers don't depend on a target.
      const preflight = await previewRelocationBond(db, ceoCorp, 1, currentTurn);
      corpRelocation = {
        corpId: ceoCorp._id.toString(),
        corpName: ceoCorp.name,
        currentHqState: ceoCorp.headquartersState,
        currentCountryId: ceoCorp.countryId,
        isImperialCeo: ceoCorp.ceoType === "imperial",
        marketCap: Math.round(baseMarketCap),
        liquidCapitalAnchor: Math.round(liquidAnchor),
        bondCooldownTurnsRemaining: preflight.cooldownTurnsRemaining,
        bondLeverageAvailable: Math.round(preflight.availableBondCapacity),
      };
    }

    return NextResponse.json({
      canRelocate: !onCooldown,
      hasParty,
      partyCountryId: auth.character.countryId ?? "US",
      partyFrontierRegions:
        partyReach && partyReach.presence.size > 0 ? [...partyReach.frontier] : null,
      remainingTurns: cooldown.remainingTurns,
      cooldownRemainingDays,
      cooldownUntil,
      cooldownDays: RELOCATION_COOLDOWN_DAYS,
      homeState: auth.character.homeState,
      federationPendingResidenceId: auth.character.federationPendingResidenceId ?? null,
      hasOffice: !!auth.character.currentOffice,
      // True when an in-country move would vacate the seat (governor/house/…).
      // Country-scoped offices (VP/President/cabinet) only resign on country change.
      officeRequiresStateResidency: officeHasStateResidency(auth.character.currentOffice),
      isCeo: !!ceoCorp,
      ceoCorpName: ceoCorp?.name ?? null,
      activeCandidacies: candidacies,
      corpRelocation,
      countryLimit,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
