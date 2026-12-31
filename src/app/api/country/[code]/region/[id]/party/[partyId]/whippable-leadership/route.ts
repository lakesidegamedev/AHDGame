import { NextResponse } from "next/server";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { isRpMode, isSingleRegionRpRegionId } from "@/lib/world/rp/rpModeManifest";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import type { BillWhip } from "@/lib/db/types/billWhip";
import type { CabinetNomination } from "@/lib/db/types/cabinet";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import {
  findPartyBySequentialId,
  getPartyIdString,
  getStatePartyOrgDocumentId,
} from "@/lib/db/partyLookup";
import {
  COUNTRY_CONFIGS,
  getSubNationalLegislatureKey,
  type CountryId,
} from "@/lib/constants/countries";
import { getCabinetWhipChamber } from "@/lib/partyWhips/constraints";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { getCachedGameStateCore } from "@/lib/gameState";
import { impeachmentStageChamberKey } from "@/lib/impeachment/impeachmentTally";
import type { Impeachment } from "@/lib/db/types/impeachment";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";
import { impeachmentsCollection } from "@/lib/db/repositories/impeachments";

interface RouteParams {
  params: Promise<{ code: string; id: string; partyId: string }>;
}

interface LeadershipItem {
  id: string;
  type: string;
  /** Chamber the item is voted in, so the panel whips the right one. */
  chamber: string;
  candidacies: Array<{
    id: string;
    nomineeName: string;
    nomineeParty?: string;
    votesFor: number;
  }>;
  existingWhips: Array<{ candidacyId?: string; attemptNumber: number }>;
  canWhip: boolean;
}

// GET /api/country/[code]/region/[id]/party/[partyId]/whippable-leadership — Return cabinet nominations that this state party's NPPs can be whipped on
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code, id: stateId, partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const authData = auth.user;

    const db = await getDb();
    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const partyKey = getPartyIdString(party);
    const statePartyKey = getStatePartyOrgDocumentId(stateId, party);
    const statePartyOrg = await statePartyOrgCollection(db).findOne({ _id: statePartyKey });

    if (!statePartyOrg) {
      return errorResponse(404, "State party organization not found");
    }

    const characterId = authData.character._id;
    const isSingleRegionRp =
      isSingleRegionRpRegionId(countryId, stateId) &&
      isRpMode(
        (
          await gameStateCollection<{ _id: string; regionMode?: string }>(db).findOne(
            { _id: "current" },
            { projection: { regionMode: 1 } }
          )
        )?.regionMode
      );
    const isChair =
      statePartyOrg.chairId?.equals(characterId) ||
      (isSingleRegionRp && party.chairId?.equals(characterId));
    const isViceChair =
      statePartyOrg.viceChairId?.equals(characterId) ||
      (isSingleRegionRp && party.viceChairId?.equals(characterId));
    const isAdmin = authData.isAdmin;

    if (!isChair && !isViceChair && !isAdmin) {
      return errorResponse(
        403,
        "Only the State Party Chair or Vice Chair can view whippable targets"
      );
    }

    const cabinetChamber = getCabinetWhipChamber(countryId);
    const subNationalChamber = getSubNationalLegislatureKey(countryId);
    const now = new Date();
    const gameStateForLeadership = await getCachedGameStateCore(db);
    const currentTurnForLeadership = gameStateForLeadership?.currentTurn ?? 0;

    // Two different chambers matter here, so they are counted separately: a
    // cabinet nomination is voted by the national upper chamber, while a
    // governor's trial is held by this state's own legislature. Gating both on
    // one query would hide impeachments from a party with no senators.
    const [cabinetOfficials, stateLegislatureOfficials] = await Promise.all([
      electedOfficialsCollection(db)
        .find({
          isNPP: true,
          party: partyKey,
          state: stateId,
          // CN: chamber key "npc" → office type "npcDelegate" (no-op elsewhere).
          officeType: getOfficeTypeForChamber(countryId, cabinetChamber),
        })
        .toArray(),
      electedOfficialsCollection(db)
        .find({
          isNPP: true,
          party: partyKey,
          state: stateId,
          officeType: getOfficeTypeForChamber(countryId, subNationalChamber),
        })
        .toArray(),
    ]);

    const items: LeadershipItem[] = [];

    // ── Governor impeachment tried by this state's legislature ──────────────
    if (stateLegislatureOfficials.length > 0) {
      const impeachments = await impeachmentsCollection(db)
        .find({
          countryId,
          targetOffice: "governor",
          state: stateId,
          stage: { $in: ["house", "senate"] },
        })
        .toArray();

      const impeachmentIds = impeachments.map((impeachment) => impeachment._id);
      const impeachmentWhips =
        impeachmentIds.length > 0
          ? await billWhipsCollection(db)
              .find({
                targetType: "impeachmentVote",
                targetId: { $in: impeachmentIds },
                partyId: partyKey,
                stateId,
              })
              .toArray()
          : [];
      const whipsByImpeachment = new Map<string, BillWhip[]>();
      for (const whip of impeachmentWhips) {
        const key = whip.targetId.toString();
        if (!whipsByImpeachment.has(key)) whipsByImpeachment.set(key, []);
        whipsByImpeachment.get(key)!.push(whip);
      }

      for (const impeachment of impeachments) {
        const stageChamber = impeachmentStageChamberKey(impeachment);
        if (!stageChamber) continue;
        const stageEndsOnTurn =
          impeachment.stage === "house"
            ? impeachment.houseVotingEndsOnTurn
            : impeachment.senateVotingEndsOnTurn;
        if (stageEndsOnTurn != null && currentTurnForLeadership > stageEndsOnTurn) continue;

        const whips = whipsByImpeachment.get(impeachment._id.toString()) ?? [];
        items.push({
          id: impeachment._id.toString(),
          type: "impeachmentVote",
          chamber: stageChamber,
          candidacies: [
            {
              id: impeachment._id.toString(),
              nomineeName: `Impeachment of ${impeachment.targetName}`,
              votesFor: 0,
            },
          ],
          existingWhips: whips.map((whip) => ({
            candidacyId: whip.candidacyId?.toString(),
            attemptNumber: whip.attemptNumber,
          })),
          canWhip: whips.length < 2,
        });
      }
    }

    // ── Cabinet nominations voted by the national upper chamber ─────────────
    if (cabinetOfficials.length > 0) {
      const nominations = await cabinetNominationsCollection(db)
        .find({ status: "active", countryId })
        .toArray();
      const activeNominations = nominations.filter(
        (nomination) =>
          !isVotingDeadlinePassed(
            nomination.votingEndsAt,
            now,
            nomination.votingEndsOnTurn,
            currentTurnForLeadership
          )
      );

      if (activeNominations.length > 0) {
        const existingWhips = await billWhipsCollection(db)
          .find({
            targetType: "cabinetNomination",
            targetId: { $in: activeNominations.map((nomination) => nomination._id) },
            chamber: cabinetChamber,
            partyId: partyKey,
            stateId,
          })
          .toArray();

        const whipsByNomination = new Map<string, BillWhip[]>();
        for (const whip of existingWhips) {
          const key = whip.targetId.toString();
          if (!whipsByNomination.has(key)) {
            whipsByNomination.set(key, []);
          }
          whipsByNomination.get(key)!.push(whip);
        }

        for (const nomination of activeNominations) {
          const whips = whipsByNomination.get(nomination._id.toString()) ?? [];
          items.push({
            id: nomination._id.toString(),
            type: `Cabinet: ${nomination.nomineeCharacterName}`,
            chamber: cabinetChamber,
            candidacies: [],
            existingWhips: whips.map((whip) => ({
              candidacyId: whip.candidacyId?.toString(),
              attemptNumber: whip.attemptNumber,
            })),
            canWhip: whips.length < 2,
          });
        }
      }
    }

    return NextResponse.json({
      speakerElections: [],
      leadershipElections: items,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
