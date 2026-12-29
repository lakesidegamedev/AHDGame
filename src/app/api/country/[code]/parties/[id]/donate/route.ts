import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { partyDonateSchema } from "@/lib/api/schemas/settings";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import type { PoliticalParty } from "@/lib/db/types/party";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { isBannedParty } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import { emitTreasuryTransaction } from "@/lib/treasury/emit";
import { emitPartyCampaignFunds } from "@/lib/financialTxLog/partyCampaignFunds";
import { COUNTRY_CURRENCY_MAP, getSeedCurrencyCode } from "@/lib/constants/currencies";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getGameStateCore } from "@/lib/gameState";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { newCharacterTransferBarrierResponse } from "@/lib/api/newCharacterTransferBarrier";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { localCampaignBalance } from "@/lib/currency/campaignBalance";
import { randomUUID } from "node:crypto";
import type { ClientSession } from "mongodb";
import { runWithOptionalTransaction } from "@/lib/db/runWithOptionalTransaction";
import { getMoneyFlowReceiptsCollection } from "@/lib/db/collections/moneyFlowReceipts";
import {
  claimMoneyFlowReceipt,
  makeLegStep,
  MoneyFlowKeyConflictError,
  runMoneyFlowSteps,
  type MoneyFlowLegOutcome,
} from "@/lib/db/nonAtomicMoneyFlow";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// POST /api/country/[code]/parties/[id]/donate — Donate personal funds to the national party treasury
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/parties/[id]/donate:${authResult.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const authUser = authResult.user;

    const parsed = await parseJsonBody(request, partyDonateSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { amount } = parsed.data;

    const db = await getDb();
    const transferGuard = await requirePlayerTransfersEnabled(db);
    if (transferGuard) return transferGuard;

    // Verify party exists
    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    // One-party-state guard: banned parties cannot accept donations.
    // Reads runtime governmentType so a post-Stage-4 conversion immediately
    // lifts the restriction.
    const runtime = await getCountryState(db, countryId);
    if (isBannedParty({ governmentType: runtime.governmentType }, party)) {
      return errorResponse(403, "Banned parties cannot accept donations.");
    }

    // Check authorization: must be a member of this party
    const [character, forexEnabled] = await Promise.all([
      charactersCollection(db).findOne(
        { _id: authUser.character._id },
        {
          projection: {
            _id: 1,
            party: 1,
            countryId: 1,
            name: 1,
            funds: 1,
            "currencyBalances.campaign": 1,
          },
        }
      ),
      isForexEnabled(),
    ]);

    if (!character) {
      return errorResponse(404, "Character not found");
    }

    const barrier = await newCharacterTransferBarrierResponse(authUser.character);
    if (barrier) return barrier;

    // Must match both party AND country to avoid cross-country collisions
    const partyCountryId = party.countryId ?? "US";
    if (character.party !== partyId || (character.countryId ?? "US") !== partyCountryId) {
      return errorResponse(403, "You must be a member of this party to donate");
    }

    // Post-Phase-6: `amount`, character campaign balance, and party treasury
    // are ALL in the same local home currency (same country = same currency).
    // No FX conversion needed anywhere along this flow.
    const now = new Date();
    const campaignFundsField = forexEnabled ? "currencyBalances.campaign" : "funds";

    // Crash-safe money flow (issue #1672): the debit and credit are keyed
    // idempotent legs, so a crash between the sequential writes reconciles to
    // exactly one donation instead of destroying funds. A replayed
    // `Idempotency-Key` returns the stored outcome without moving money again.
    const headerKey = request.headers.get("Idempotency-Key");
    if (headerKey !== null && (headerKey.length === 0 || headerKey.length > 128)) {
      return errorResponse(400, "Invalid Idempotency-Key header");
    }
    const flowKey = headerKey ?? randomUUID();
    const fingerprint = `${authUser.character._id.toHexString()}:${party._id.toHexString()}:${amount}:${campaignFundsField}`;
    const characters = charactersCollection(db);
    const parties = politicalPartiesCollection(db);
    const receipts = await getMoneyFlowReceiptsCollection(db);
    const previousReceipt = headerKey ? await receipts.findOne({ _id: flowKey }) : null;
    if (previousReceipt && previousReceipt.fingerprint !== fingerprint) {
      throw new MoneyFlowKeyConflictError(flowKey);
    }
    if (previousReceipt?.status === "completed") {
      return NextResponse.json({
        success: true,
        message: `Donated $${amount.toLocaleString()} to ${party.name}`,
        amount,
        duplicate: true,
      });
    }
    const balanceLocal = localCampaignBalance(character, forexEnabled);
    if (previousReceipt?.status !== "in_progress" && amount > balanceLocal) {
      return errorResponse(400, `Insufficient funds. Available: $${balanceLocal.toLocaleString()}`);
    }
    const mapDonationError = (index: number, outcome: MoneyFlowLegOutcome): Error => {
      if (index === 0) return new Error("PARTY_DONATION_FUNDS_CHANGED");
      if (outcome === "missing") return new Error("PARTY_DONATION_PARTY_MISSING");
      return new Error("PARTY_DONATION_PARTY_MISSING");
    };
    const runDonation = async (session?: ClientSession) => {
      const opts = session ? { session } : {};
      const claim = await claimMoneyFlowReceipt(receipts, flowKey, fingerprint, opts);
      if (claim === "duplicate") return claim;
      await runMoneyFlowSteps(
        receipts,
        flowKey,
        [
          makeLegStep(flowKey, {
            name: "donor-debit",
            collection: characters,
            docId: authUser.character._id,
            field: campaignFundsField,
            delta: -amount,
            minBalance: amount,
            set: { updatedAt: now },
          }),
          makeLegStep(flowKey, {
            name: "party-credit",
            collection: parties,
            docId: party._id,
            field: "treasury",
            delta: amount,
            set: { updatedAt: now },
          }),
        ],
        (step, outcome) => mapDonationError(step.index, outcome),
        opts
      );
      return claim;
    };

    const donationClaim = await runWithOptionalTransaction(
      async (session) => runDonation(session),
      async () => runDonation()
    );

    if (donationClaim === "fresh") {
      await emitTreasuryTransaction({
        db,
        countryId,
        partyId,
        holderType: "party",
        holderId: partyId,
        category: "donations",
        direction: "credit",
        amount,
        memo: `Donation from ${character.name}`,
        counterparty: {
          type: "character",
          id: authUser.character._id.toString(),
          label: character.name,
        },
        now,
      });
      const gameState = await getGameStateCore().catch(() => null);
      await emitPartyCampaignFunds(db, {
        characterId: authUser.character._id,
        characterName: character.name,
        amount: -amount,
        currencyCode: gameState
          ? getSeedCurrencyCode(countryId, gameState.preset ?? DEFAULT_SEED_PRESET)
          : (COUNTRY_CURRENCY_MAP[countryId] ?? "USD"),
        turn: gameState?.currentTurn ?? 0,
        partyId: party._id.toString(),
        partyName: party.name,
        flow: "donation",
      });
    }

    return NextResponse.json({
      success: true,
      message: `Donated $${amount.toLocaleString()} to ${party.name}`,
      amount,
      ...(donationClaim !== "fresh" ? { duplicate: true } : {}),
    });
  } catch (error) {
    if (error instanceof Error && error.message === "PARTY_DONATION_FUNDS_CHANGED") {
      return errorResponse(
        409,
        "Your available campaign funds changed before the donation completed."
      );
    }
    if (error instanceof Error && error.message === "PARTY_DONATION_PARTY_MISSING") {
      return errorResponse(
        409,
        "The party could not be credited because it changed during the donation."
      );
    }
    return handleRouteError(error);
  }
}
