import { logger } from "@/lib/observability/logger";
import { isFedChairCountry } from "@/lib/centralBank/rules/fedChair";
import { getIncompatibleOfficeHolders } from "@/lib/cabinet/officeCompatibility";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { handleRouteError, forbidden, badRequest, notFound, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { isNominationWindowOpen } from "@/lib/turn/centralBankChairSelection";
import { getGameStateCore } from "@/lib/gameState";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { notifyCbExecutiveNominationDiscord } from "@/lib/centralBankChairEvents";
import { getCentralBankScope } from "@/lib/centralBank/helpers";
import { randomUUID } from "node:crypto";
import { applyNominateSpend } from "@/lib/centralBank/nominateSpend";
import { getMoneyFlowReceiptsCollection } from "@/lib/db/collections/moneyFlowReceipts";
import { MoneyFlowKeyConflictError } from "@/lib/db/nonAtomicMoneyFlow";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";

interface RouteContext {
  params: Promise<{ code: string }>;
}

const schema = z.object({
  characterId: schemas.objectId,
});

export async function POST(request: Request, context: RouteContext) {
  try {
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/central-bank/nominate:${authResult.user.userId}`,
      10,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const auth = authResult.user;

    const { code } = await context.params;
    const countryId = code.toUpperCase() as CountryId;
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) return NextResponse.json(notFound("Country not found").toJson(), { status: 404 });

    const db = await getDb();
    const { bankId, memberCountries } = await getCentralBankScope(db, countryId);

    // Caller must be an executive of a member country for this bank
    const callerCountryId = auth.character.countryId as CountryId;
    const callerConfig = COUNTRY_CONFIGS[callerCountryId];
    const execOffice = callerConfig?.officeTypes.find((o) => o.isExecutive);
    if (!execOffice)
      return NextResponse.json(badRequest("No executive office configured").toJson(), {
        status: 400,
      });

    const callerOffice = auth.character.currentOffice;
    if (
      !memberCountries.includes(callerCountryId) ||
      !callerOffice ||
      callerOffice.type !== execOffice.key
    )
      return NextResponse.json(forbidden().toJson(), { status: 403 });

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const centralBanks = centralBanksCollection(db);

    const bank = await centralBanks.findOne({ _id: bankId });
    if (!bank)
      return NextResponse.json(notFound("Central bank not found").toJson(), { status: 404 });

    // Validate target character
    const targetId = new ObjectId(parsed.data.characterId);

    // Crash-safe spend: the debit is a keyed idempotent leg and the
    // nomination push a terminal keyed write, so a crash between them
    // reconciles on replay instead of charging for nothing.
    const headerKey = request.headers.get("Idempotency-Key");
    if (headerKey !== null && (headerKey.length === 0 || headerKey.length > 128)) {
      return errorResponse(400, "Invalid Idempotency-Key header");
    }
    const flowKey = headerKey ?? randomUUID();
    const fingerprint = `${bankId}:${targetId.toHexString()}`;
    const receipts = await getMoneyFlowReceiptsCollection(db);
    // A completed retry sees the window, the nominations list, and the action
    // balance *after* the first request, so read its receipt before those
    // mutable preconditions. An interrupted flow must likewise reach the
    // keyed spend for recovery.
    const previousReceipt = headerKey ? await receipts.findOne({ _id: flowKey }) : null;
    if (previousReceipt && previousReceipt.fingerprint !== fingerprint) {
      throw new MoneyFlowKeyConflictError(flowKey);
    }
    if (previousReceipt?.status === "completed") {
      const nominations = (bank.nominations ?? []).map((n) => ({
        characterId: n.characterId.toString(),
        characterName: n.characterName,
        nominatedByName: n.nominatedByName,
        nominatedAt: n.nominatedAt,
      }));
      return NextResponse.json({ success: true, nominations, duplicate: true });
    }
    // A retry of an interrupted flow skips the mutable preconditions below:
    // the first request already passed them, and the state it left behind
    // (nomination landed, action spent, window advanced) must not fail its
    // own recovery.
    const recovering = previousReceipt?.status === "in_progress";
    if (isFedChairCountry(countryId) && !recovering) {
      return errorResponse(
        400,
        "Nominate the Federal Reserve chair through the committee confirmation process."
      );
    }

    // Check nomination window
    if (!recovering) {
      const gameState = await getGameStateCore();
      const currentTurn = gameState?.currentTurn ?? 0;
      if (!isNominationWindowOpen(bank, currentTurn))
        return NextResponse.json(
          badRequest(
            "Nominations are not open. The window opens during the final year of the chair's term, or at any time when the seat is vacant or held by a caretaker."
          ).toJson(),
          { status: 400 }
        );
    }

    // Max 3 nominations
    if (!recovering && (bank.nominations?.length ?? 0) >= 3)
      return NextResponse.json(badRequest("Maximum of 3 nominations reached").toJson(), {
        status: 400,
      });

    const target = await charactersCollection(db).findOne(
      { _id: targetId },
      { projection: { userId: 1, countryId: 1, "currentOffice.type": 1, name: 1, avatarUrl: 1 } }
    );
    if (!target)
      return NextResponse.json(badRequest("Character not found").toJson(), { status: 400 });

    // Must be a player
    if (!target.userId)
      return NextResponse.json(badRequest("Only player characters can be nominated").toJson(), {
        status: 400,
      });

    // Must be in this bank's member countries
    if (!memberCountries.includes(target.countryId as CountryId))
      return NextResponse.json(badRequest("Character must be in a member country").toJson(), {
        status: 400,
      });

    if (
      !recovering &&
      (await getIncompatibleOfficeHolders(db, "bank", [targetId])).has(targetId.toString())
    ) {
      return errorResponse(
        400,
        "Leave the incompatible cabinet or central bank role before nomination"
      );
    }

    // Target must not hold the executive office
    const targetExecOffice = COUNTRY_CONFIGS[target.countryId as CountryId]?.officeTypes.find(
      (o) => o.isExecutive
    );
    if (targetExecOffice && target.currentOffice?.type === targetExecOffice.key)
      return NextResponse.json(
        badRequest("The current executive cannot be nominated for central bank chair").toJson(),
        { status: 400 }
      );

    // Not already nominated
    const alreadyNominated = (bank.nominations ?? []).some(
      (n) => n.characterId.toString() === targetId.toString()
    );
    if (!recovering && alreadyNominated)
      return NextResponse.json(badRequest("Character is already nominated").toJson(), {
        status: 400,
      });

    // Caller must have at least 1 action point
    if (!recovering && (auth.character.actions ?? 0) < 1)
      return NextResponse.json(
        badRequest("You need at least 1 action point to nominate").toJson(),
        { status: 400 }
      );

    const nomination = {
      characterId: targetId,
      characterName: target.name,
      nominatedBy: auth.character._id,
      nominatedByName: auth.character.name,
      nominatedAt: new Date(),
    };
    let duplicate = false;
    try {
      ({ duplicate } = await applyNominateSpend(db, {
        bankId,
        nominatorId: auth.character._id,
        nomination,
        fingerprint,
        idempotencyKey: flowKey,
      }));
    } catch (error) {
      if ((error as Error).message === "INSUFFICIENT_ACTIONS") {
        return NextResponse.json(
          badRequest("You need at least 1 action point to nominate").toJson(),
          { status: 400 }
        );
      }
      if ((error as Error).message.startsWith("NOMINATION_CONFLICT")) {
        return NextResponse.json(
          badRequest("This nomination was already submitted. Please refresh.").toJson(),
          { status: 409 }
        );
      }
      throw error;
    }

    // If a caretaker NPP currently holds this non-US bank, flag the vacancy once
    // so the next chair-selection turn promotes the executive's nominee instead
    // of making the country wait out a 4-year caretaker term.
    if (!duplicate && bank.chairMode === "npp" && bank.chairCharacterId == null) {
      await centralBanks.updateOne(
        { _id: bankId, chairMode: "npp", chairCharacterId: null },
        { $set: { vacancyAwaitingAutomaticSelection: true, updatedAt: new Date() } }
      );
    }

    const updated = await centralBanks.findOne({ _id: bankId });
    const nominations = (updated?.nominations ?? []).map((n) => ({
      characterId: n.characterId.toString(),
      characterName: n.characterName,
      nominatedByName: n.nominatedByName,
      nominatedAt: n.nominatedAt,
    }));

    notifyCbExecutiveNominationDiscord(
      countryId,
      target.name,
      auth.character.name,
      target.avatarUrl
    ).catch((err) => logger.error("central-bank/nominate", "Discord webhook failed", err));

    return NextResponse.json({
      success: true,
      nominations,
      ...(duplicate ? { duplicate: true } : {}),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
