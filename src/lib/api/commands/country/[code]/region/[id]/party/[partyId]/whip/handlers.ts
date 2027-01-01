// src/app/api/state/[id]/party/[partyId]/whip/route.ts
import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { z } from "zod";
import type { BillWhip } from "@/lib/db/types/billWhip";
import type { CabinetNomination } from "@/lib/db/types/cabinet";
import type { Bill } from "@/lib/db/types/legislation";
import {
  applyWhipVotesToBill,
  applyWhipVotesToStateBill,
  applyWhipVotesToCabinet,
  applyWhipVotesToImpeachment,
} from "@/lib/congress/applyWhipVotes";
import { statecraftWhipBonus } from "@/lib/partyWhips/whipSuccess";
import { USE_GROWTH_INCREMENT } from "@/lib/stats/statsConstants";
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
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  getCabinetWhipChamber,
  isCabinetNominationInCountry,
  isWhippableChamber,
} from "@/lib/partyWhips/constraints";
import { getPartyNppControlStatus } from "@/lib/parties/antiAbuseGuards";
import { inferWhipIssuerRole } from "@/lib/partyWhips/issuerRole";
import { impeachmentStageChamberKey } from "@/lib/impeachment/impeachmentTally";
import { getGameStateCore } from "@/lib/gameState";

import { getBillWhipWindowStart } from "@/lib/congress/billWhipPhase";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { billsCollection } from "@/lib/db/repositories/bills";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";
import type { Document } from "mongodb";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";
import { impeachmentsCollection } from "@/lib/db/repositories/impeachments";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";

interface RouteParams {
  params: Promise<{ code: string; id: string; partyId: string }>;
}

const whipSchema = z.object({
  targetType: z.enum(["bill", "cabinetNomination", "impeachmentVote"]),
  targetId: z.string().regex(/^[a-f\d]{24}$/i, "Invalid target ID"),
  chamber: z.string().min(1, "Chamber required"),
  direction: z.enum(["for", "against"]),
  mode: z.enum(["soft", "hard"]).default("hard"),
});

// POST /api/country/[code]/region/[id]/party/[partyId]/whip — Issue a state party whip directive for a bill or leadership election
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
/**
 * POST /api/state/[id]/party/[partyId]/whip
 * Create a whip directive for bills or leadership elections
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, id, partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const stateId = id;

    // Get authenticated user with character
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/region/[id]/party/[partyId]/whip:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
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

    // Check authorization - only Chair and Vice Chair can whip
    const characterId = authData.character._id;
    const isChair = statePartyOrg.chairId?.equals(characterId);
    const isViceChair = statePartyOrg.viceChairId?.equals(characterId);
    const isAdmin = authData.isAdmin;

    if (!isChair && !isViceChair && !isAdmin) {
      return errorResponse(
        403,
        "Only the State Party Chair or Vice Chair can issue whip directives"
      );
    }

    const nppControl = await getPartyNppControlStatus({
      db,
      countryId,
      party,
      actor: authData.character,
      isAdmin,
    });
    if (!nppControl.ok) {
      return errorResponse(403, nppControl.error);
    }

    const parsed = await parseJsonBody(request, whipSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { targetType, targetId, chamber, direction, mode } = parsed.data;
    if (!isWhippableChamber(countryId, chamber)) {
      return errorResponse(400, "Invalid chamber for this country");
    }
    const cabinetChamber = getCabinetWhipChamber(countryId);
    const subNationalChamber = getSubNationalLegislatureKey(countryId);
    const federalBillCountryFilter = {
      $or: [{ countryId }, { countryId: { $exists: false } }],
    };

    // Validate target exists and is active
    const targetOid = new ObjectId(targetId);
    let whipWindowStart: Date | undefined;
    if (targetType === "bill") {
      const bill =
        chamber === subNationalChamber
          ? await stateBillsCollection(db).findOne({
              _id: targetOid,
              stateId,
              status: { $in: ["active", "veto_override"] },
            })
          : await billsCollection(db).findOne({
              _id: targetOid,
              status: {
                $in: ["active", "active_other", "active_both", "veto_override", "override_shugiin"],
              },
              ...federalBillCountryFilter,
            });
      if (!bill) {
        return errorResponse(404, "Bill not found or voting not open");
      }
      if (chamber !== subNationalChamber) {
        whipWindowStart = getBillWhipWindowStart(bill as Bill);
      }
    } else if (targetType === "cabinetNomination") {
      const nomination = await cabinetNominationsCollection<Document>(
        db
      ).findOne<CabinetNomination>({
        _id: targetOid,
        status: "active",
      });
      if (!nomination) {
        return errorResponse(404, "Cabinet nomination not found or not active");
      }
      if (!isCabinetNominationInCountry(nomination, countryId)) {
        return errorResponse(404, "Cabinet nomination not found or not active");
      }
      if (chamber !== cabinetChamber) {
        return errorResponse(
          400,
          `Cabinet nominations can only be whipped in the ${cabinetChamber}`
        );
      }
    } else if (targetType === "impeachmentVote") {
      const impeachment = await impeachmentsCollection(db).findOne({
        _id: targetOid,
        countryId,
        stage: { $in: ["house", "senate"] },
      });
      if (!impeachment) {
        return errorResponse(404, "Impeachment not found or no longer open for voting");
      }
      // A state party may only whip the trial of its OWN state's governor.
      // Presidential cases are the national party's surface.
      if (impeachment.targetOffice !== "governor" || impeachment.state !== stateId) {
        return errorResponse(400, "Only this state's governor impeachment can be whipped here");
      }
      const stageChamber = impeachmentStageChamberKey(impeachment);
      if (!stageChamber || chamber !== stageChamber) {
        return errorResponse(
          400,
          `This impeachment is being voted in the ${stageChamber ?? "no open"} chamber`
        );
      }
      const stageEndsOnTurn =
        impeachment.stage === "house"
          ? impeachment.houseVotingEndsOnTurn
          : impeachment.senateVotingEndsOnTurn;
      const impeachTurn = (await getGameStateCore(db))?.currentTurn ?? 0;
      if (stageEndsOnTurn != null && impeachTurn > stageEndsOnTurn) {
        return errorResponse(404, "Voting for this impeachment stage has closed");
      }
    }

    // Check existing whips (max 2 per target/chamber)
    const existingWhips = await billWhipsCollection(db)
      .find({
        targetType,
        targetId: targetOid,
        chamber,
        partyId: partyKey,
        stateId,
        ...(whipWindowStart ? { createdAt: { $gte: whipWindowStart } } : {}),
      })
      .toArray();

    if (existingWhips.length >= 2) {
      return errorResponse(400, "Maximum 2 whip attempts per bill/chamber reached");
    }

    const attemptNumber = (existingWhips.length + 1) as 1 | 2;

    // Create whip
    const now = new Date();
    const whipDoc: Omit<BillWhip, "_id"> = {
      targetType,
      targetId: targetOid,
      chamber,
      direction,
      mode,
      issuedBy: "stateParty",
      countryId,
      stateId,
      partyId: partyKey,
      issuedByCharacterId: characterId,
      issuedByRole: inferWhipIssuerRole(isChair, isViceChair),
      audience: "npp",
      attemptNumber,
      createdAt: now,
      updatedAt: now,
    };

    const result = await billWhipsCollection(db).insertOne(whipDoc as BillWhip);

    // Fetch party NPPs in this state/chamber and cast their votes immediately
    const nppOfficials = await electedOfficialsCollection(db)
      .find({
        isNPP: true,
        // Country-scope the officials. `state` already implies a country, but party sequentialIds collide across countries, so keep the filter explicit and uniform with the other whip routes.
        countryId,
        party: partyKey,
        state: stateId,
        // Resolve the chamber key to the office type members are stored under
        // (CN: "npc" → "npcDelegate"); a state chair whipping a federal CN bill
        // would otherwise match no delegates and the whip would fall on nobody.
        officeType: getOfficeTypeForChamber(countryId, chamber),
      })
      .toArray();

    const nppIds = nppOfficials.map((o) => o.nppId).filter((id): id is ObjectId => !!id);

    const npps =
      nppIds.length > 0
        ? await nppsCollection(db)
            .find({ _id: { $in: nppIds } })
            .toArray()
        : [];

    const nppMap = new Map(npps.map((n) => [n._id.toString(), n]));

    let fellInLine = 0;
    let ignored = 0;

    // Statecraft sharpens a chair's whip and trains the stat (use-growth).
    const whipStatecraftBonus = statecraftWhipBonus(authData.character.stats?.statecraft);
    const grantStatecraftXp = async () => {
      await charactersCollection(db).updateOne(
        { _id: characterId },
        { $inc: { "statXp.statecraft": USE_GROWTH_INCREMENT } }
      );
    };

    if (targetType === "bill") {
      if (chamber === subNationalChamber) {
        const bill = await stateBillsCollection(db).findOne({ _id: targetOid, stateId });
        if (!bill) {
          return errorResponse(404, "Bill not found or voting not open");
        }
        // Phase 4: whip application resolves NPP votes via cross-pressure
        // (see @/lib/turn/npp/crossPressure.ts). Load the bill's legislation
        // type, all state demographics, and the current turn for the snapshot.
        const [legislationType, stateDemographicsArr, gameStateDoc, gameConfigDoc] =
          await Promise.all([
            bill.legislationTypeId
              ? legislationTypesCollection(db).findOne({ _id: bill.legislationTypeId })
              : Promise.resolve(null),
            stateDemographicsCollection(db)
              .find({
                _id: {
                  $in: [
                    ...new Set(
                      [...nppMap.values()]
                        .map((n) => n.homeState)
                        .filter((s): s is string => typeof s === "string")
                    ),
                  ],
                },
              })
              .toArray(),
            gameStateCollection(db).findOne(
              { _id: "current" },
              { projection: { currentTurn: 1, preset: 1 } }
            ),
            gameConfigCollection(db).findOne(
              { _id: "default" },
              { projection: { districtPressureEnabled: 1 } }
            ),
          ]);
        const stateDemographicsByState = new Map(stateDemographicsArr.map((s) => [s._id, s]));
        const r = await applyWhipVotesToStateBill(
          db,
          bill,
          direction,
          nppOfficials,
          nppMap,
          {
            legislationType,
            stateDemographicsByState,
            currentTurn: gameStateDoc?.currentTurn ?? 0,
            whipperCharacterId: characterId,
            preset: gameStateDoc?.preset,
            districtPressureEnabled: gameConfigDoc?.districtPressureEnabled !== false,
          },
          mode,
          whipStatecraftBonus
        );
        fellInLine = r.fellInLine;
        ignored = r.ignored;
        if (authData.character.stats) await grantStatecraftXp();
      } else {
        const bill = await billsCollection(db).findOne({ _id: targetOid });
        if (!bill || (bill.countryId && bill.countryId !== countryId)) {
          return errorResponse(404, "Bill not found or voting not open");
        }
        const [legislationType, stateDemographicsArr, gameStateDoc, gameConfigDoc] =
          await Promise.all([
            bill.legislationTypeId
              ? legislationTypesCollection(db).findOne({ _id: bill.legislationTypeId })
              : Promise.resolve(null),
            stateDemographicsCollection(db)
              .find({
                _id: {
                  $in: [
                    ...new Set(
                      [...nppMap.values()]
                        .map((n) => n.homeState)
                        .filter((s): s is string => typeof s === "string")
                    ),
                  ],
                },
              })
              .toArray(),
            gameStateCollection(db).findOne(
              { _id: "current" },
              { projection: { currentTurn: 1, preset: 1 } }
            ),
            gameConfigCollection(db).findOne(
              { _id: "default" },
              { projection: { districtPressureEnabled: 1 } }
            ),
          ]);
        const stateDemographicsByState = new Map(stateDemographicsArr.map((s) => [s._id, s]));
        const r = await applyWhipVotesToBill(
          db,
          bill,
          direction,
          nppOfficials,
          nppMap,
          {
            legislationType,
            stateDemographicsByState,
            currentTurn: gameStateDoc?.currentTurn ?? 0,
            whipperCharacterId: characterId,
            preset: gameStateDoc?.preset,
            districtPressureEnabled: gameConfigDoc?.districtPressureEnabled !== false,
          },
          mode,
          whipStatecraftBonus
        );
        fellInLine = r.fellInLine;
        ignored = r.ignored;
        if (authData.character.stats) await grantStatecraftXp();
      }
    } else if (targetType === "cabinetNomination") {
      const r = await applyWhipVotesToCabinet(
        db,
        targetOid,
        direction,
        nppOfficials,
        nppMap,
        mode,
        whipStatecraftBonus
      );
      fellInLine = r.fellInLine;
      ignored = r.ignored;
      if (authData.character.stats) await grantStatecraftXp();
    } else if (targetType === "impeachmentVote") {
      const r = await applyWhipVotesToImpeachment(
        db,
        targetOid,
        direction,
        nppOfficials,
        nppMap,
        mode,
        whipStatecraftBonus
      );
      fellInLine = r.fellInLine;
      ignored = r.ignored;
      if (authData.character.stats) await grantStatecraftXp();
    }

    const ignoredFlavor = ["defied the whip", "remained unconvinced", "stood their ground"][
      Math.floor(Math.random() * 3)
    ];
    const regionLabel = formatRaceRegion(stateId, countryId);
    const message =
      targetType === "bill" && mode === "soft"
        ? `Soft whip directive issued (attempt ${attemptNumber}/2). This advisory pressure will feed into future NPP bill votes in ${regionLabel}.`
        : `Whip directive issued (attempt ${attemptNumber}/2). ${fellInLine} NPPs fell in line. ${ignored} NPPs ${ignoredFlavor}.`;

    return NextResponse.json({
      success: true,
      whipId: result.insertedId.toString(),
      attemptNumber,
      fellInLine,
      ignored,
      ignoredFlavor,
      message,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
