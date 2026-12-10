import { eligibleFedChairNpp } from "@/lib/centralBank/fedChairNppEligibility";
import { getExecutiveCharacterIds } from "@/lib/elections/executiveOffice";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
/**
 * POST /api/country/[code]/fomc/nominate — the executive nominates a player or
 * NPP politician to a specific FOMC committee seat (optionally the chair). The
 * nomination is Senate-confirmed by `processFomcNominationLifecycle`; on
 * confirmation the nominee is installed into the seat on `centralBanks.fomcBoard`.
 */
import { withSessionDb } from "@/lib/db/sessionDb";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import {
  chairAppointmentIdentity,
  fenceFedChairTurn,
  nomineeSeatedOnBoard,
} from "@/lib/centralBank/fedChairAdmission";
import { isFedChairCountry, isFedChairNomination } from "@/lib/centralBank/rules/fedChair";
import { canNominateForFomcSeat } from "@/lib/centralBank/rules/fomcSeatSchedule";
import { getIncompatibleOfficeHolders } from "@/lib/cabinet/officeCompatibility";

import { requiresCabinetIndependence } from "@/lib/cabinet/rules/officeCompatibility";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { handleRouteError, forbidden, badRequest, notFound, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getCentralBankScope } from "@/lib/centralBank/helpers";
import { getGameState } from "@/lib/gameState";
import type { FomcNomination } from "@/lib/db/types/centralBank";
import { FOMC_VOTE_WINDOW_TURNS, FOMC_PLAYER_VOTE_WINDOW_MS } from "@/lib/db/types/centralBank";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";

interface RouteContext {
  params: Promise<{ code: string }>;
}

const schema = z
  .object({
    seatId: z.string().min(1),
    alignment: z.enum(["hawk", "dove"]),
    makeChair: z.boolean().optional(),
    nomineeCharacterId: schemas.objectId.optional(),
    nomineeNppId: schemas.objectId.optional(),
  })
  .refine((v) => Boolean(v.nomineeCharacterId) !== Boolean(v.nomineeNppId), {
    message: "Provide exactly one of nomineeCharacterId or nomineeNppId",
  });

export async function POST(request: Request, context: RouteContext) {
  try {
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    const auth = authResult.user;

    const rateLimit = checkRateLimit(`fomc-nominate:${auth.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { code } = await context.params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId])
      return NextResponse.json(notFound("Country not found").toJson(), { status: 404 });

    const db = await getDb();
    const { bankId, memberCountries } = await getCentralBankScope(db, countryId);

    // Caller must be the executive of a member country of this bank.
    const callerCountryId = auth.character.countryId as CountryId;
    const execOffice = COUNTRY_CONFIGS[callerCountryId]?.officeTypes.find((o) => o.isExecutive);
    const callerOffice = auth.character.currentOffice;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const body = parsed.data;

    const bank = await centralBanksCollection(db).findOne({ _id: bankId });
    if (!bank?.fomcBoard)
      return NextResponse.json(notFound("Committee not found").toJson(), { status: 404 });
    const selectedSeat = bank.fomcBoard.find((s) => s.seatId === body.seatId);
    if (!selectedSeat)
      return NextResponse.json(badRequest("Unknown seat").toJson(), { status: 400 });
    const fedChair = isFedChairNomination({
      countryId,
      seatIsChair: selectedSeat.isChair,
      makeChair: body.makeChair,
    });
    if (
      !fedChair &&
      (!execOffice ||
        !memberCountries.includes(callerCountryId) ||
        !callerOffice ||
        callerOffice.type !== execOffice.key)
    )
      return NextResponse.json(forbidden().toJson(), { status: 403 });
    const gameState = await getGameState();
    const currentTurn = gameState?.currentTurn ?? 0;

    if (fedChair && !selectedSeat.isChair)
      return errorResponse(400, "Select the chair seat for a chair nomination.");
    const seatEligibility = canNominateForFomcSeat(selectedSeat, currentTurn);
    if (!seatEligibility.allowed) {
      return errorResponse(
        400,
        fedChair
          ? `The chair seat opens for renewal nominations on turn ${seatEligibility.opensAtTurn}.`
          : `This seat opens for renewal nominations on turn ${seatEligibility.opensAtTurn}.`
      );
    }

    // One active, awaiting-acceptance, or confirmed-successor nomination per seat at a time.
    const existing = await fomcNominationsCollection(db).findOne({
      bankId,
      seatId: body.seatId,
      status: { $in: ["active", "awaiting_choice", "confirmed_pending_term"] },
    });
    if (existing)
      return NextResponse.json(
        badRequest(
          existing.status === "confirmed_pending_term"
            ? "A confirmed successor is already scheduled for this seat"
            : "A nomination for this seat is already before the Senate"
        ).toJson(),
        { status: 400 }
      );

    // Resolve the nominee's display name + party.
    const nomineeCharacterId = body.nomineeCharacterId
      ? new ObjectId(body.nomineeCharacterId)
      : null;
    const nomineeNppId = body.nomineeNppId ? new ObjectId(body.nomineeNppId) : null;
    if (
      fedChair &&
      nomineeSeatedOnBoard(bank.fomcBoard, nomineeCharacterId, nomineeNppId, selectedSeat.seatId)
    )
      return errorResponse(400, "Nominee already holds another committee seat.");
    let occupantType: "player" | "npp";
    let nomineeName: string;
    let nomineeParty: string | undefined;
    if (nomineeCharacterId) {
      const char = await charactersCollection(db).findOne(
        { _id: nomineeCharacterId },
        { projection: { _id: 1, userId: 1, countryId: 1, name: 1, party: 1 } }
      );
      if (!char) return NextResponse.json(notFound("Nominee not found").toJson(), { status: 404 });
      if (fedChair) {
        const active = char.userId ? await getCharacterByUserId(db, char.userId) : null;
        const executives = await getExecutiveCharacterIds(db, [countryId]);
        if (
          !char.userId ||
          char.countryId !== countryId ||
          !active?._id.equals(char._id) ||
          executives.has(char._id.toString())
        )
          return errorResponse(400, "Nominee is not eligible for Fed chair.");
      }
      if (
        requiresCabinetIndependence(
          bank.countryId ?? countryId,
          body.makeChair === true ||
            bank.fomcBoard.find((s) => s.seatId === body.seatId)?.isChair === true
        )
      ) {
        if (
          (await getIncompatibleOfficeHolders(db, "bank", [nomineeCharacterId])).has(
            nomineeCharacterId.toString()
          )
        ) {
          return errorResponse(
            400,
            "Leave the incompatible cabinet or central bank role before nomination"
          );
        }
      }
      occupantType = "player";
      nomineeName = char.name;
      nomineeParty = char.party;
    } else {
      const npp = await nppsCollection(db).findOne(
        { _id: nomineeNppId! },
        { projection: { _id: 1, name: 1, party: 1 } }
      );
      if (!npp) return NextResponse.json(notFound("Nominee not found").toJson(), { status: 404 });
      if (fedChair && !(await eligibleFedChairNpp(db, npp._id)))
        return errorResponse(400, "Nominee is not eligible for Fed chair.");
      occupantType = "npp";
      nomineeName = npp.name;
      nomineeParty = npp.party;
    }

    const now = new Date();

    const nomination: Omit<FomcNomination, "_id"> = {
      countryId,
      bankId,
      seatId: body.seatId,
      makeChair: fedChair || (body.makeChair ?? false),
      ...(fedChair ? { chairAppointment: chairAppointmentIdentity(selectedSeat) } : {}),
      nomineeCharacterId,
      nomineeNppId,
      nomineeName,
      nomineeParty,
      occupantType,
      alignment: body.alignment,
      proposedByPresidentId: auth.character._id,
      proposedByPresidentName: auth.character.name,
      status: "active",
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      votingStartedAt: now,
      votingEndsOnTurn: currentTurn + FOMC_VOTE_WINDOW_TURNS,
      iteration: gameState?.iteration,
      proposedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    const nominationId = new ObjectId();
    if (fedChair) {
      const admitted = await withSessionDb(db, async (tx) => {
        if (!(await fenceFedChairTurn(tx, now))) return false;
        const president = await electedOfficialsCollection(tx).findOne({
          countryId: "US",
          officeType: "president",
          characterId: auth.character._id,
        });
        if (!president || !isFedChairCountry(auth.character.countryId)) return false;
        const banks = centralBanksCollection(tx);
        const latest = await banks.findOne({ _id: bankId });
        const chair = latest?.fomcBoard?.find((seat) => seat.isChair);
        if (
          !latest ||
          !chair ||
          !canNominateForFomcSeat(chair, currentTurn).allowed ||
          nomineeSeatedOnBoard(latest.fomcBoard, nomineeCharacterId, nomineeNppId, chair.seatId) ||
          JSON.stringify(chairAppointmentIdentity(chair)) !==
            JSON.stringify(nomination.chairAppointment)
        )
          return false;
        const existingChair = await fomcNominationsCollection(tx).findOne({
          bankId,
          status: { $in: ["active", "awaiting_choice", "confirmed_pending_term"] },
          $or: [{ makeChair: true }, { seatId: chair.seatId }],
        });
        if (existingChair) return false;
        const claim = await banks.updateOne(
          { _id: bankId, chairNominationId: null },
          { $set: { chairNominationId: nominationId } }
        );
        if (claim.matchedCount !== 1) return false;
        await fomcNominationsCollection(tx).insertOne({ _id: nominationId, ...nomination });
        return true;
      });
      if (!admitted)
        return errorResponse(409, "The chair nomination is unavailable or the turn is processing.");
    } else {
      await fomcNominationsCollection(db).insertOne({ _id: nominationId, ...nomination });
    }

    return NextResponse.json({
      ok: true,
      nominationId: nominationId.toString(),
      votingEndsOnTurn: nomination.votingEndsOnTurn,
      votingEndsAt: new Date(now.getTime() + FOMC_PLAYER_VOTE_WINDOW_MS).toISOString(),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
