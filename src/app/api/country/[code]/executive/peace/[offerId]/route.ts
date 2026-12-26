// POST /api/country/[code]/executive/peace/[offerId] — accept, reject or withdraw
// Auth: head of government OR the foreign seat holder — either one, no precedence.
// Errors: 400, 401, 403, 404, 409.
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { z } from "zod";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { getConflict } from "@/lib/db/collections/conflicts";
import { getPeaceOffersCollection } from "@/lib/db/collections/peaceOffers";
import { isOfferLive, validatePeaceOffer, maxIndemnityForGdp } from "@/lib/military/peaceOffer";
import { loadTermSettlement } from "@/lib/settlement/queries/termSettlement";
import { RegionCessionRejected } from "@/lib/military/rules/regionCession";
import { acceptPeace } from "@/lib/military/acceptPeace";
import { flushServerPosthog } from "@/lib/analytics/serverPosthog";
import { getCountryState } from "@/lib/countryState";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

const bodySchema = z.object({ action: z.enum(["accept", "reject", "withdraw"]) });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; offerId: string }> }
) {
  try {
    const { code, offerId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    if (!ObjectId.isValid(offerId)) {
      return errorResponse(404, "That offer does not exist.");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const { character } = auth.user;

    const db = await getDb();
    const gs = await (
      await getGameStateCollection(db)
    ).findOne({ _id: "current" }, { projection: { currentTurn: 1 } });
    const currentTurn = gs?.currentTurn ?? 0;

    const gate = await requirePeaceNegotiator(db, countryId, character._id, auth.user.isAdmin);
    if (!gate.ok) return gate.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { action } = parsed.data;

    const offer = await getPeaceOffersCollection(db).findOne({ _id: new ObjectId(offerId) });
    if (!offer) {
      return errorResponse(404, "That offer does not exist.");
    }

    const recognizedAcceptance =
      action === "accept" && offer.status === "accepted" && offer.application != null;
    const resumableAcceptance = recognizedAcceptance && offer.application?.phase !== "completed";

    // Lazy expiry: a row can still say "pending" and be long dead. Checked here so a
    // stale offer cannot be accepted, rejected or withdrawn into a different state.
    // An already-claimed acceptance is the exception: its frozen plan must remain
    // resumable even after expiry or partial roster cleanup.
    if (!recognizedAcceptance && !isOfferLive(offer, currentTurn)) {
      await getPeaceOffersCollection(db).updateOne(
        { _id: offer._id, status: "pending" },
        { $set: { status: "expired" } }
      );
      return errorResponse(409, "That offer is no longer open.");
    }

    // Withdrawing is the offerer's move; accepting and rejecting are the recipient's.
    // Getting this backwards would let a country accept its own offer.
    const mustBe = action === "withdraw" ? offer.fromCountry : offer.toCountry;
    if (mustBe !== countryId) {
      return errorResponse(
        403,
        action === "withdraw"
          ? "Only the country that made an offer can withdraw it."
          : "Only the country an offer was made to can answer it."
      );
    }

    if (action !== "accept") {
      const status = action === "reject" ? "rejected" : "withdrawn";
      const r = await getPeaceOffersCollection(db).updateOne(
        { _id: offer._id, status: "pending" },
        {
          $set: {
            status,
            resolvedBy: character._id.toString(),
            resolvedTurn: currentTurn,
          },
        }
      );
      if (r.modifiedCount === 0) {
        return errorResponse(409, "That offer is no longer open.");
      }
      return NextResponse.json({ success: true, status });
    }

    // A client may retry after the server committed but the response was lost.
    // Completed application receipts make the retry a successful read of the same result.
    if (recognizedAcceptance && offer.application?.phase === "completed") {
      const warResolved = offer.application.resolutionWinner !== null;
      if (warResolved) await flushServerPosthog();
      return NextResponse.json({ success: true, status: "accepted", warResolved });
    }

    // Revalidated at acceptance, not just at offer time. An offer sits for turns
    // while the world moves: the war may have ended, or either party may have left
    // it, and applying a stale deal would move money over a war nobody is fighting.
    const conflict = await getConflict(db, offer.conflictId);
    if (!conflict) {
      return errorResponse(409, "That war no longer exists.");
    }
    if (!resumableAcceptance) {
      // Re-check the GDP cap at acceptance too: an offer stored before the cap
      // existed, or one whose payer's GDP has since fallen, must not move an
      // over-cap sum. maxIndemnityForGdp(null) → null skips the cap only when the
      // payer has no GDP, which validatePeaceOffer treats as "no ceiling passed";
      // that mirrors the pre-cap behaviour for the (unexpected) no-GDP payer and
      // never loosens a real cap.
      // Only an indemnity has a GDP ceiling to re-check. The other terms carry no
      // figure that could have drifted while the offer sat.
      let maxAmount: number | null = null;
      if (offer.term.kind === "indemnity") {
        const payerBudget = await federalBudgetCollection(db).findOne(
          { countryId: offer.term.payer },
          { projection: { gdp: 1 } }
        );
        maxAmount = maxIndemnityForGdp(payerBudget?.gdp);
        if (maxAmount === null) {
          return errorResponse(409, "Payer GDP is unavailable to validate the indemnity cap.");
        }
      }
      // The target's system is re-read too: a country converted by some other route
      // while this offer sat must not be converted again to what it already is.
      const targetState = await getCountryState(db, offer.toCountry);
      // The crisis is re-read for the same reason as the GDP cap and the target's
      // system: it may have moved while the offer sat. It is also LOAD-BEARING here in
      // a way those two are not, because `settlement` fails closed — omit it and every
      // reunification offer becomes impossible to accept, however legal it was to send.
      const settlement =
        offer.term.kind === "reunification" ? await loadTermSettlement(db, conflict._id) : null;
      const still = validatePeaceOffer(
        conflict,
        offer.fromCountry,
        offer.toCountry,
        offer.term,
        offer.leaver,
        maxAmount,
        targetState.governmentType,
        null,
        settlement
      );
      if (!still.ok) {
        return errorResponse(409, still.error);
      }
    }

    const applied = await acceptPeace(db, offer, conflict, currentTurn, character._id.toString());
    if (!applied.applied) {
      return errorResponse(409, "That offer is no longer open.");
    }
    if (applied.resolved) await flushServerPosthog();

    return NextResponse.json({
      success: true,
      status: "accepted",
      warResolved: applied.resolved,
    });
  } catch (error) {
    if (error instanceof RegionCessionRejected) return errorResponse(409, error.message);
    return handleRouteError(error);
  }
}
