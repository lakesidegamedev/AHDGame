import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { getVotingUpperChamberKey } from "@/lib/countries/rules/officeLayout";
// src/app/api/parties/[id]/whippable-bills/route.ts
import { NextResponse } from "next/server";
import { handleRouteError, forbidden, notFound, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { resolveWhipIssuerRole } from "@/lib/congress/billWhipPanelData";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getChamberLeaderRole } from "@/lib/partyWhips/constraints";
import type { BillWhip } from "@/lib/db/types/billWhip";
import type { Bill } from "@/lib/db/types/legislation";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { CountryId } from "@/lib/constants/countries";
import { isBillWhipInCurrentPhase } from "@/lib/congress/billWhipPhase";
import {
  summarizePlayerWhips,
  type PlayerWhipSummaryEntry,
} from "@/lib/partyWhips/playerWhipSummary";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { billsCollection } from "@/lib/db/repositories/bills";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

interface WhipSummary {
  existingWhips: Array<{
    direction: string;
    attemptNumber: number;
    issuedByRole?: string;
    mode: "soft" | "hard";
  }>;
  canWhip: boolean;
}

interface PlayerWhipSummary {
  existingWhips: PlayerWhipSummaryEntry[];
  canWhip: boolean;
}

interface BillWhipItem {
  bill: { id: string; title: string; status: string };
  // Per-audience whip status
  nppWhip: WhipSummary;
  playerWhip: PlayerWhipSummary;
  // Back-compat aliases — mirror nppWhip.*; remove after consumer audit
  existingWhips: Array<{ direction: string; attemptNumber: number; issuedByRole?: string }>;
  canWhip: boolean;
}

// GET /api/country/[code]/parties/[id]/whippable-bills — Return active federal bills where the party has legislators
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404
/**
 * GET /api/parties/[id]/whippable-bills
 * Returns federal bills where any party member (NPP or character) is a legislator,
 * with per-audience whip status so the UI can gate the FOR/AGAINST buttons correctly.
 */
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    const authData = authResult.user;

    const db = await getDb();

    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return NextResponse.json(notFound("Party not found").toJson(), { status: 404 });
    }

    const partyIdStr = String(party.sequentialId);

    const characterId = authData.character?._id;
    const isChair = !!characterId && !!party.chairId?.equals(characterId);
    const isViceChair = !!characterId && !!party.viceChairId?.equals(characterId);
    const isAdmin = authData.isAdmin;
    const leaderChambers: string[] = [];
    if (countryId === COUNTRY_CONFIGS.US.id && characterId) {
      const [houseLeader, senateLeader] = await Promise.all([
        getChamberLeaderRole(db, characterId, "house", partyIdStr),
        getChamberLeaderRole(db, characterId, "senate", partyIdStr),
      ]);
      if (houseLeader) leaderChambers.push("house");
      if (senateLeader) leaderChambers.push("senate");
    }
    const canViewAllChambers = isChair || isViceChair || isAdmin;
    if (!canViewAllChambers && leaderChambers.length === 0) {
      return NextResponse.json(
        forbidden("Only the Chair or Vice Chair can view whippable bills").toJson(),
        { status: 403 }
      );
    }

    const now = new Date();
    const gameStateForBills = await getCachedGameStateCore(db);
    const currentTurnForBills = gameStateForBills?.currentTurn ?? 0;
    const stillOpen = (turnField: string, dateField: string) => ({
      $or: [
        { [turnField]: { $gt: currentTurnForBills } },
        { [turnField]: { $exists: false }, [dateField]: { $gt: now } },
      ],
    });

    const { config } = await loadRuntimeCountryOffices(db, countryId, gameStateForBills?.preset);
    const countryLowerKey = config.legislature.lowerChamber.key;
    const countryUpperKey = getVotingUpperChamberKey(config);
    const countryChambers = countryUpperKey
      ? [countryLowerKey, countryUpperKey]
      : [countryLowerKey];
    const billCountryFilter = {
      $or: [
        { countryId },
        { countryId: { $exists: false }, currentChamber: { $in: countryChambers } },
      ],
    };

    const activeBills = await billsCollection(db)
      .find({
        $and: [
          billCountryFilter,
          {
            $or: [
              { status: "active", ...stillOpen("votingEndsOnTurn", "votingEndsAt") },
              {
                status: "active_other",
                ...stillOpen("otherChamberVotingEndsOnTurn", "otherChamberVotingEndsAt"),
              },
              {
                // Whippable while EITHER chamber is open. Nested, not spread: stillOpen
                // returns an $or object on the turn branch and a flat one otherwise.
                status: "active_both",
                $or: [
                  stillOpen("votingEndsOnTurn", "votingEndsAt"),
                  stillOpen("otherChamberVotingEndsOnTurn", "otherChamberVotingEndsAt"),
                ],
              },
              {
                status: "veto_override",
                ...stillOpen("overrideVotingEndsOnTurn", "overrideVotingEndsAt"),
              },
              // JP Shūgiin override (Sangiin rejection) reuses the main votingEndsAt;
              // the override vote happens in the Shūgiin only.
              { status: "override_shugiin", ...stillOpen("votingEndsOnTurn", "votingEndsAt") },
            ],
          },
        ],
      })
      .toArray();

    const upperKey = getVotingUpperChamberKey(config);
    const lowerKey = config.legislature.lowerChamber.key;
    const chamberKeys = upperKey ? [upperKey, lowerKey] : [lowerKey];

    // Resolve each chamber key to the office type its members are stored under
    // (CN: "npc" → "npcDelegate"; identity for every other country). Querying the
    // raw chamber key found zero CN delegates, so the CN whip panel showed no
    // bills at all.
    const officeTypeByChamberKey = new Map(
      chamberKeys.map((key) => [key, getOfficeTypeForChamber(countryId, key, undefined, config)])
    );

    // Union of NPP and character officials so bills surface for either audience.
    // Country-scoped because party sequentialIds collide across countries and
    // some office types (e.g. "senate") are shared between countries.
    const allOfficials = await electedOfficialsCollection(db)
      .find({
        countryId,
        party: partyIdStr,
        officeType: { $in: [...officeTypeByChamberKey.values()] },
      })
      .toArray();

    if (allOfficials.length === 0) {
      const emptyResult: Record<string, BillWhipItem[]> = {};
      for (const key of chamberKeys) emptyResult[key] = [];
      return NextResponse.json(
        canViewAllChambers
          ? emptyResult
          : Object.fromEntries(
              Object.entries(emptyResult).filter(([chamber]) => leaderChambers.includes(chamber))
            )
      );
    }

    const billIds = activeBills.map((b) => b._id);
    const existingWhips = await billWhipsCollection(db)
      .find({
        targetType: "bill",
        targetId: { $in: billIds },
        partyId: partyIdStr,
        issuedBy: "nationalParty",
      })
      .toArray();

    // Group whips by (bill, chamber, audience). Legacy rows without audience are "npp".
    const nppWhips = new Map<string, BillWhip[]>();
    const charWhips = new Map<string, BillWhip[]>();
    const activeBillsById = new Map(activeBills.map((bill) => [bill._id.toString(), bill]));
    for (const w of existingWhips) {
      const bill = activeBillsById.get(w.targetId.toString());
      if (bill && !isBillWhipInCurrentPhase(bill, w)) continue;
      const key = `${w.targetId}_${w.chamber}`;
      const target = w.audience === "character" ? charWhips : nppWhips;
      if (!target.has(key)) target.set(key, []);
      target.get(key)!.push(w);
    }

    const result: Record<string, BillWhipItem[]> = {};
    for (const key of chamberKeys) result[key] = [];

    for (const bill of activeBills) {
      const activeChambers: string[] = [];
      if (bill.status === "veto_override" || bill.status === "active_both") {
        activeChambers.push(...chamberKeys);
      } else if (bill.currentChamber && chamberKeys.includes(bill.currentChamber)) {
        activeChambers.push(bill.currentChamber);
      }

      for (const chamber of activeChambers) {
        const hasPartyMembersInChamber = allOfficials.some(
          (o) => o.officeType === officeTypeByChamberKey.get(chamber)
        );
        if (!hasPartyMembersInChamber) continue;

        const whipKey = `${bill._id}_${chamber}`;
        const npp = nppWhips.get(whipKey) ?? [];
        const char = charWhips.get(whipKey) ?? [];

        const nppSummary: WhipSummary = {
          existingWhips: npp.map((w) => ({
            direction: w.direction,
            attemptNumber: w.attemptNumber,
            issuedByRole: resolveWhipIssuerRole(w, party),
            mode: w.mode ?? "hard",
          })),
          canWhip: npp.length < 2,
        };
        const playerSummary: PlayerWhipSummary = {
          existingWhips: summarizePlayerWhips(char, party),
          canWhip: !char.some((whip) => whip.mode === "soft"),
        };

        result[chamber].push({
          bill: {
            id: bill._id.toString(),
            title: bill.title,
            status: bill.status,
          },
          nppWhip: nppSummary,
          playerWhip: playerSummary,
          // Back-compat — same as nppWhip.*
          existingWhips: nppSummary.existingWhips,
          canWhip: nppSummary.canWhip,
        });
      }
    }

    return NextResponse.json(
      canViewAllChambers
        ? result
        : Object.fromEntries(
            Object.entries(result).filter(([chamber]) => leaderChambers.includes(chamber))
          )
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
