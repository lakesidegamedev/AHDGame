import { withSessionDb } from "@/lib/db/sessionDb";
import {
  fenceCentralBankAuthority,
  nextPolicyTimestamp,
  policySnapshotFields,
  staleMonetaryPolicy,
} from "@/lib/monetaryPolicy/commands/updatePrimeRate";
import { withNoStore } from "@/lib/api/withNoStore";
// GET/POST /api/country/[code]/central-bank/fx-regime
// The seated chair declares the exchange-rate regime and capital controls.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 409, 429

import { effectiveInterventionPolicy } from "@/lib/currency/intervention/rules";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { handleRouteError, forbidden, notFound, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  getBankId,
  getConfiguredSharedBankMemberCountries,
  getMonetaryPolicyScope,
} from "@/lib/centralBank/helpers";
import { sendMultiCountryGameEvent } from "@/lib/discordWebhooks";
import { buildFxRegimeChangeEmbed } from "@/lib/centralBankWebhook";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { recordAudit } from "@/lib/audit/recordAudit";
import { createSystemNewsPost } from "@/lib/news";
import { describeTrinity, resolveTrinity, type FxRegime } from "@/lib/currency/exchangeRateRegime";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";

interface RouteContext {
  params: Promise<{ code: string }>;
}

const schema = z.object({
  regime: z.enum(["float", "band", "peg"]),
  capitalControls: z.boolean(),
  /** Required when declaring a peg. */
  pegTarget: z.number().positive().optional(),
});

/** Turns between regime changes. A regime nobody believes is not a regime. */
export const FX_REGIME_COOLDOWN_TURNS = 48;

export const GET = withNoStore(async function GET(_request: Request, context: RouteContext) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const { code } = await context.params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId])
      return NextResponse.json(notFound("Country not found").toJson(), { status: 404 });

    const db = await getDb();
    const scope = await getMonetaryPolicyScope(db, countryId);
    const fxCountryId = scope.currencyCode === "EUR" ? "DE" : countryId;
    const fx = await exchangeRatesCollection(db).findOne({ countryId: fxCountryId });
    const regime: FxRegime = fx?.fxRegime ?? (fx?.interventionPolicy ? "band" : "float");
    const capitalControls = fx?.capitalControls === true;
    const trinity = resolveTrinity(regime, capitalControls);

    return NextResponse.json({
      regime,
      capitalControls,
      pegTarget: fx?.pegTarget ?? null,
      trinity,
      summary: describeTrinity(trinity),
      changeableFromTurn: (fx?.fxRegimeSetAtTurn ?? 0) + FX_REGIME_COOLDOWN_TURNS,
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

export async function POST(request: Request, context: RouteContext) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`fx-regime:${auth.user.userId}`, 5, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { code } = await context.params;
    const countryId = code.toUpperCase() as CountryId;
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) return NextResponse.json(notFound("Country not found").toJson(), { status: 404 });

    const db = await getDb();
    const scope = await getMonetaryPolicyScope(db, countryId);
    const fxCountryId = scope.currencyCode === "EUR" ? "DE" : countryId;
    const bank = await centralBanksCollection(db).findOne(
      { _id: scope.bankId },
      {
        projection: {
          chairCharacterId: 1,
          chairControlsLocked: 1,
          chairTermExpiresAtTurn: 1,
          governmentControlled: 1,
          updatedAt: 1,
        },
      }
    );
    if (!bank)
      return NextResponse.json(notFound("Central bank not found").toJson(), { status: 404 });

    if (
      bank.chairControlsLocked ||
      !bank.chairCharacterId ||
      bank.chairCharacterId.toString() !== auth.user.character._id.toString()
    )
      return NextResponse.json(
        forbidden(
          `Only the ${config.centralBank.chairTitle} can set the exchange-rate regime.`
        ).toJson(),
        { status: 403 }
      );

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { regime, capitalControls, pegTarget } = parsed.data;

    if (regime === "peg" && !(pegTarget && pegTarget > 0))
      return errorResponse(400, "A peg needs a target rate.");

    const fx = await exchangeRatesCollection(db).findOne({ countryId: fxCountryId });
    if (!fx)
      return NextResponse.json(notFound("No exchange rate for this country").toJson(), {
        status: 404,
      });

    // Capture the regime the country is leaving: the update below overwrites it.
    const previousRegime: FxRegime = fx.fxRegime ?? (fx.interventionPolicy ? "band" : "float");
    const turn = await getCurrentTurn(db);
    const since = fx.fxRegimeSetAtTurn ?? -Infinity;
    if (turn - since < FX_REGIME_COOLDOWN_TURNS) {
      const wait = FX_REGIME_COOLDOWN_TURNS - (turn - since);
      return errorResponse(
        409,
        `A regime nobody believes is not a regime. ${Math.ceil(wait)} more turn(s) before it can be changed again.`
      );
    }

    await withSessionDb(db, async (transactionDb) => {
      await fenceCentralBankAuthority(transactionDb, bank);
      const result = await exchangeRatesCollection(transactionDb).updateOne(
        {
          _id: fx._id,
          countryId: fxCountryId,
          ...policySnapshotFields(fx, [
            "fxRegime",
            "capitalControls",
            "pegTarget",
            "fxRegimeSetAtTurn",
            "interventionPolicy",
            "updatedAt",
          ]),
        },
        {
          $set: {
            fxRegime: regime,
            capitalControls,
            pegTarget: regime === "peg" ? pegTarget : null,
            fxRegimeSetAtTurn: turn,
            ...(regime === "peg"
              ? {
                  interventionPolicy: {
                    ...effectiveInterventionPolicy({ ...fx, fxRegime: regime, pegTarget })!,
                    setByCharacterId: auth.user.character._id,
                    setByCharacterName: auth.user.character.name,
                    setAtTurn: turn,
                    lastAdjustedAtTurn: turn,
                  },
                }
              : {}),
            updatedAt: nextPolicyTimestamp(fx.updatedAt),
          },
          // Leaving a peg for band requires a corridor through the band controls.
          ...(regime === "float" || (fx.fxRegime === "peg" && regime === "band")
            ? { $unset: { interventionPolicy: "" } }
            : {}),
        }
      );
      if (result.matchedCount !== 1) throw staleMonetaryPolicy();
    });

    const trinity = resolveTrinity(regime, capitalControls);
    createSystemNewsPost(
      `The ${config.centralBank.name} declared a ${regime === "float" ? "floating" : regime === "peg" ? "pegged" : "banded"} exchange rate${capitalControls ? " with capital controls" : ""}. ${describeTrinity(trinity)}`,
      "legislation"
    ).catch(() => {});

    // A regime change alters the rules for every holder, so it goes to the country
    // channel the way a rate change does. Shared banks notify every member.
    const sharedMembers = getConfiguredSharedBankMemberCountries(getBankId(countryId));
    sendMultiCountryGameEvent(
      sharedMembers.length > 0 ? sharedMembers : [countryId],
      buildFxRegimeChangeEmbed({
        countryId,
        previousRegime,
        regime,
        capitalControls,
        pegTarget: pegTarget ?? null,
        changedByName: auth.user.character.name,
      })
    ).catch(() => {});

    recordAudit({
      source: "api",
      action: "centralBank.fxRegime.set",
      category: "money",
      turn,
      ts: new Date(),
      subject: { type: "character", id: auth.user.character._id, name: auth.user.character.name },
      outcome: "ok",
      meta: { countryId, regime, capitalControls, pegTarget: pegTarget ?? null },
    });

    return NextResponse.json({
      success: true,
      regime,
      capitalControls,
      trinity,
      summary: describeTrinity(trinity),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
