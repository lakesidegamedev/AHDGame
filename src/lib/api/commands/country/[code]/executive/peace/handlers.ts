// GET  /api/country/[code]/executive/peace?conflictId=… — offers touching this country
// POST /api/country/[code]/executive/peace — offer to leave a war
// Auth: head of government OR the foreign seat holder — either one, no precedence.
// Errors: 400, 401, 403, 404, 409.
import { NextResponse } from "next/server";
import type { OptionalId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { loadTermSettlement } from "@/lib/settlement/queries/termSettlement";
import { principalOf } from "@/lib/military/principal";
import { getSettlementCrisesCollection } from "@/lib/db/collections";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { z } from "zod";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { getConflict, listConflictsForCountry } from "@/lib/db/collections/conflicts";
import {
  getPeaceOffersCollection,
  findLiveOffer,
  listOffersForCountry,
  reapExpiredOffers,
} from "@/lib/db/collections/peaceOffers";
import {
  validatePeaceOffer,
  checkRegionCessionWar,
  isOfferLive,
  maxIndemnityForGdp,
  withdrawalGate,
  loadPartySequentialIds,
  loadPartyChoicesFor,
  partyDisplayName,
} from "@/lib/military/peaceOffer";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import { getCountryState } from "@/lib/countryState";
import { opposedBelligerents } from "@/lib/military/occupation";
import { PEACE_OFFER_DURATION_TURNS, type PeaceOfferDoc } from "@/lib/db/types/peaceOffer";
import { moderatedBillText } from "@/lib/api/schemas/congress";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { getAllCountryAccess, getCountryAccessFromDb } from "@/lib/countryAccess";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { acceptPeace } from "@/lib/military/acceptPeace";

async function regionCessionChoices(
  db: Awaited<ReturnType<typeof getDb>>,
  from: CountryId,
  to: CountryId
) {
  const geography = await import("@/lib/military/regionCessionGeography");
  return geography.regionCessionChoices(db, from, to);
}

const bodySchema = z.object({
  conflictId: z.string().min(1),
  toCountry: z.string().min(2).max(3),
  // A discriminated union, so a body carrying two terms cannot parse. Note
  // `parliamentaryMonarchy` is deliberately ABSENT: a settlement cannot install a
  // crown, and refusing it at the schema is stronger than refusing it in the
  // validator alone.
  /**
   * Which party this deal removes. Omitted means the sender, which is the original
   * shape and what every existing client sends.
   */
  leaver: z.enum(["us", "them"]).optional(),
  term: z.discriminatedUnion("kind", [
    // A white peace carries no fields: it is the absence of a term, and the whole of
    // its effect is that the war resolves with no victor recorded.
    z.object({ kind: z.literal("white_peace") }),
    z.object({
      kind: z.literal("indemnity"),
      payer: z.string().min(2).max(3),
      amount: z.number().finite().min(0),
    }),
    z.object({
      kind: z.literal("regime_change"),
      targetSystem: z.enum(["presidential", "parliamentaryRepublic", "onePartyState"]),
      // Which party takes power. Only meaningful for `onePartyState`, which
      // `validatePeaceTerm` enforces — the schema accepts it either way so the
      // contradiction is refused with a reason rather than a shape error.
      rulingPartyId: z.number().int().positive().optional(),
    }),
    z.object({
      kind: z.literal("demilitarisation"),
      turns: z.number().int().positive(),
    }),
    // Carries no fields: the crisis names the two Germanies, and the validator
    // checks that this war is the one carrying it.
    z.object({ kind: z.literal("reunification") }),
    z.object({ kind: z.literal("region_cession"), regionId: z.string().min(1).max(64) }),
  ]),
  // Player-authored text another player reads, so it takes the body-copy policy —
  // not the stricter name filter reserved for public page titles.
  justification: moderatedBillText(z.string().max(1000)).optional(),
});

/** Shared preamble: country valid, conflicts on, authenticated, negotiator. */
async function open(code: string) {
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) {
    return { bad: errorResponse(400, "Invalid country code") };
  }
  const auth = await requireAuthWithCharacter();
  if (!auth.ok) return { bad: auth.response };

  const db = await getDb();
  const gs = await (
    await getGameStateCollection(db)
  ).findOne({ _id: "current" }, { projection: { currentTurn: 1 } });

  const { character } = auth.user;
  // Head of government OR the foreign seat holder, either one, no precedence —
  // the same shape declare-war uses for isHog || isDefence. NOT
  // requireForeignMinister, which gives a seated minister exclusivity and would
  // refuse the head of government outright.
  const gate = await requirePeaceNegotiator(db, countryId, character._id, auth.user.isAdmin);
  if (!gate.ok) return { bad: gate.response };

  return { db, countryId, character, currentTurn: gs?.currentTurn ?? 0 };
}

export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const ctx = await open(code);
    if (ctx.bad) return ctx.bad;
    const { db, countryId, currentTurn } = ctx;

    // Wars this country is actually FIGHTING, not merely hosting.
    // `listConflictsForCountry` also matches `hostCountry`, and a country can host a
    // war it is not a belligerent in — there is nothing for it to negotiate there.
    // A war awaiting terms is excluded too: it has already been won, the POST would
    // refuse an offer for it, and listing it would put a choice in the dropdown that
    // cannot go anywhere.
    const wars = (await listConflictsForCountry(db, countryId)).filter(
      (c) =>
        !isConflictConcluded(c.status) &&
        ((c.sideA.countries as string[]).includes(countryId) ||
          (c.sideB.countries as string[]).includes(countryId))
    );

    const offers = await listOffersForCountry(
      db,
      wars.map((w) => w._id),
      countryId
    );
    // Converge stale rows while we are here. Never the authority on liveness —
    // `isOfferLive` is — just bookkeeping that saves a scheduled sweeper.
    await reapExpiredOffers(db, offers, currentTurn);

    // Party lists for every country that could be offered terms, so the form can
    // name a ruling party on a conversion to a one-party state. Loaded ONCE for
    // the whole payload rather than per war: a country on two fronts is one
    // lookup, not two, and the enemy map below stays synchronous.
    const enemyCountries = new Set<CountryId>();
    for (const w of wars) {
      const onA = (w.sideA.countries as string[]).includes(countryId);
      for (const e of onA ? w.sideB.countries : w.sideA.countries) {
        if (opposedBelligerents(w, countryId, e)) enemyCountries.add(e);
      }
    }
    // A regime change that NAMES a ruling party is a materially different deal
    // from one that leaves it to resolve, and the country being asked to accept
    // has to be able to see which party it would be handing power to. The term
    // stores an id; the reader needs a name. An offer's target is added to the
    // same load, because an incoming offer converts US and the enemy set covers
    // only the countries we could offer terms to.
    for (const offer of offers) {
      if (offer.term.kind !== "regime_change" || offer.term.rulingPartyId == null) continue;
      enemyCountries.add(offer.toCountry);
    }

    // ONE query for every country involved, not one per country: a nation on
    // several fronts would otherwise turn a single page load into ten round trips.
    const [partiesByCountry, countryAccess] = await Promise.all([
      loadPartyChoicesFor(db, [...enemyCountries]),
      enemyCountries.size > 0 ? getAllCountryAccess(db) : null,
    ]);

    // Which of these wars is carrying a settlement crisis, and who its challenger is.
    // ONE query for every war on the page. The challenger's identity is what decides
    // the DIRECTION of a reunification rather than who may propose one: either
    // founding belligerent may, and the incumbent is the side that withdraws.
    const crises = await getSettlementCrisesCollection(db);
    const frozen = await crises
      .find({
        status: "frozen",
        conflictId: { $in: wars.map((w) => w._id) },
      } as Parameters<typeof crises.find>[0])
      .toArray();
    const challengerByWar = new Map(
      frozen.map((c) => [c.conflictId as string, c.challengerEntityId as string])
    );
    const nameOf = (country: CountryId, partyId: number): string | null =>
      partyDisplayName(partiesByCountry.get(country), partyId);

    return NextResponse.json({
      currentTurn,
      wars: await Promise.all(
        wars.map(async (w) => {
          const onA = (w.sideA.countries as string[]).includes(countryId);
          return {
            conflictId: w._id,
            conflictNumber: w.conflictId,
            name: w.name,
            attackerNation: w.sideA.countries[0] ?? null,
            defenderNation: w.sideB.countries[0] ?? null,
            declaredByBillId: w.declaredByBillId ?? null,
            // Only countries that can be offered terms; empty for generated forces.
            // Carries the withdrawalGate verdict so the form can explain refusals
            // before composing an offer the POST would reject. Same gate as POST.
            // reunificationLeaver: which side withdraws under a reunification on
            // this war, or null if not applicable. Server-decided so the form does
            // not need to know settlement facts.
            reunificationLeaver: !challengerByWar.has(w._id)
              ? null
              : challengerByWar.get(w._id) === countryId
                ? ("them" as const)
                : ("us" as const),
            enemies: await Promise.all(
              (onA ? w.sideB.countries : w.sideA.countries)
                .filter((e) => opposedBelligerents(w, countryId, e))
                .map(async (e) => {
                  const gate = withdrawalGate(w, countryId, e);
                  return {
                    country: e,
                    economyOnly: countryAccess?.[e]?.econOnly === true,
                    cessionToUs: checkRegionCessionWar(w, e, countryId).ok
                      ? await regionCessionChoices(db, e, countryId)
                      : [],
                    cessionToThem: checkRegionCessionWar(w, countryId, e).ok
                      ? await regionCessionChoices(db, countryId, e)
                      : [],
                    // Reunification is settled BETWEEN THE TWO FOUNDERS, so it is offered
                    // only against the opposing principal, and only by ours. The route
                    // enforces the same rule; this keeps the option off a picker where it
                    // would always be refused.
                    canReunify:
                      challengerByWar.has(w._id) &&
                      principalOf(w, onA ? "A" : "B") === countryId &&
                      principalOf(w, onA ? "B" : "A") === e,
                    endsWar: gate.endsWar,
                    endsWarReason: gate.endsWarReason,
                    guestsLeaving: gate.guests,
                    withdrawalBlocked: gate.blocked,
                    // WHAT OUR OWN DEPARTURE WOULD DO, and it has to be asked once PER
                    // ENEMY rather than once per war. Our leaving ends the war outright
                    // when we and the country we settle with both founded it, so the
                    // answer depends on who is across the table and a single war-level
                    // reading has no counterparty to be right about. Asked with the roles
                    // swapped, which is what the gate's own arguments mean: they are the
                    // ones staying, we are the ones leaving.
                    ourDeparture: (() => {
                      const ours = withdrawalGate(w, e, countryId);
                      return {
                        endsWar: ours.endsWar,
                        endsWarReason: ours.endsWarReason,
                        guestsLeaving: ours.guests,
                      };
                    })(),
                    // Whole percents, for copy. The form shows the reader how far off
                    // they are rather than only that they are.
                    progressPct: Math.round(gate.progress * 100),
                    requiredPct: Math.round(gate.required * 100),
                    // The parties a conversion could install here. Same helper the
                    // POST validates against, so anything offerable is acceptable.
                    parties: partiesByCountry.get(e) ?? [],
                  };
                })
            ),
          };
        })
      ),
      offers: offers.map((o) => ({
        id: o._id.toString(),
        conflictId: o.conflictId,
        fromCountry: o.fromCountry,
        toCountry: o.toCountry,
        term: o.term,
        /**
         * The named ruling party's display name, when the term names one. Null
         * otherwise, which is also what a term that leaves the choice to the
         * conversion reads as.
         */
        rulingPartyName:
          o.term.kind === "regime_change" && o.term.rulingPartyId != null
            ? nameOf(o.toCountry, o.term.rulingPartyId)
            : null,
        leaver: o.leaver,
        justification: o.justification ?? null,
        // Derived, not the stored field: a row can say "pending" and be expired.
        status: isOfferLive(o, currentTurn)
          ? "pending"
          : o.status === "pending"
            ? "expired"
            : o.status,
        offeredTurn: o.offeredTurn,
        expiresTurn: o.expiresTurn,
        /** True when this country is the one being asked to accept. */
        incoming: o.toCountry === countryId,
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const ctx = await open(code);
    if (ctx.bad) return ctx.bad;
    const { db, countryId, character, currentTurn } = ctx;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const toCountry = parsed.data.toCountry.toUpperCase() as CountryId;
    if (!Object.hasOwn(COUNTRY_CONFIGS, toCountry)) {
      return errorResponse(400, "That country does not exist.");
    }
    const conflict = await getConflict(db, parsed.data.conflictId);
    if (!conflict) {
      return errorResponse(404, "That war does not exist.");
    }
    const targetAccess = await getCountryAccessFromDb(db, toCountry);
    const requestedTerm = parsed.data.term;
    if (targetAccess.econOnly && requestedTerm.kind !== "white_peace") {
      return errorResponse(
        400,
        "Economy-only governments accept white peace. Use the victory terms window for concessions."
      );
    }

    const leaver = parsed.data.leaver === "them" ? toCountry : countryId;
    let term: PeaceTerm;
    if (requestedTerm.kind === "region_cession") {
      const receiving = leaver === countryId ? toCountry : countryId;
      const gate = checkRegionCessionWar(conflict, leaver, receiving);
      if (!gate.ok) return errorResponse(400, gate.error);
      const choices = await regionCessionChoices(db, leaver, receiving);
      const selected = choices.find((choice) => choice.id === requestedTerm.regionId);
      if (!selected) return errorResponse(409, "That region is no longer eligible to be ceded.");
      term = {
        kind: "region_cession",
        regionId: selected.id,
        regionName: selected.name,
        cedingCountry: leaver,
        receivingCountry: receiving,
      };
    } else if (requestedTerm.kind === "indemnity") {
      term = { ...requestedTerm, payer: requestedTerm.payer.toUpperCase() as CountryId };
    } else {
      term = requestedTerm;
    }

    // Cap the indemnity at a multiple of the PAYER's GDP. Without it, `amount` is
    // bounded only by `>= 0`, and accept would move an arbitrary sum. Reject a
    // payer with no usable GDP rather than assume one (an assumed GDP is an
    // uncapped indemnity by the back door).
    //
    // Only read for an indemnity: a GDP ceiling is meaningless for the other terms,
    // and refusing a regime change because the target has no GDP on record would be
    // a bar with no reason behind it.
    let maxAmount: number | null = null;
    if (term.kind === "indemnity") {
      const payerBudget = await federalBudgetCollection(db).findOne(
        { countryId: term.payer },
        { projection: { gdp: 1 } }
      );
      maxAmount = maxIndemnityForGdp(payerBudget?.gdp);
      if (maxAmount == null) {
        return errorResponse(
          400,
          "The paying country has no GDP on record to size an indemnity against."
        );
      }
    }

    // The target's live system, so a conversion that would change nothing is
    // refused before it is ever offered.
    const targetState = await getCountryState(db, toCountry);

    // Loaded only for the term that can name a party, so an indemnity or a
    // demilitarisation does not pay for a query it never reads.
    const targetPartyIds =
      term.kind === "regime_change" && term.rulingPartyId != null
        ? await loadPartySequentialIds(db, toCountry)
        : null;

    // Loaded only for the term that can settle a crisis, so an indemnity does not pay
    // for a query it never reads. Null is a REFUSAL for a reunification term, not a
    // skipped check: see `PeaceTermContext.settlement`.
    const settlement =
      term.kind === "reunification" ? await loadTermSettlement(db, parsed.data.conflictId) : null;

    const check = validatePeaceOffer(
      conflict,
      countryId,
      toCountry,
      term,
      leaver,
      maxAmount,
      targetState.governmentType,
      targetPartyIds,
      settlement
    );
    if (!check.ok) return errorResponse(400, check.error);

    // One live offer per (conflict, from, to). Re-offering means withdrawing first,
    // so a country cannot paper the recipient with variants. Directional on purpose:
    // the other side may hold its own open offer at the same time.
    const existing = await findLiveOffer(db, conflict._id, countryId, toCountry, currentTurn);
    if (existing) {
      return errorResponse(
        409,
        "You already have an offer open with that country. Withdraw it first."
      );
    }

    const doc: Omit<PeaceOfferDoc, "_id"> = {
      conflictId: conflict._id,
      fromCountry: countryId,
      toCountry,
      leaver,
      term,
      ...(parsed.data.justification ? { justification: parsed.data.justification } : {}),
      status: "pending" as const,
      offeredTurn: currentTurn,
      expiresTurn: currentTurn + PEACE_OFFER_DURATION_TURNS,
      offeredBy: character._id.toString(),
    };
    if (targetAccess.econOnly) {
      return await withAtomicEconomicCommand(db, async (db) => {
        const [liveConflict, liveAccess, clock] = await Promise.all([
          getConflict(db, conflict._id),
          getCountryAccessFromDb(db, toCountry),
          getGameStateCollection(db).then((states) =>
            states.findOne({ _id: "current" }, { projection: { currentTurn: 1 } })
          ),
        ]);
        if (!liveConflict || !liveAccess.econOnly || !clock) {
          return errorResponse(
            409,
            "The war or receiving government changed. Refresh and try again."
          );
        }
        const liveCheck = validatePeaceOffer(liveConflict, countryId, toCountry, term, leaver);
        if (!liveCheck.ok) return errorResponse(409, liveCheck.error);
        if (await findLiveOffer(db, conflict._id, countryId, toCountry, clock.currentTurn)) {
          return errorResponse(409, "You already have an offer open with that country.");
        }
        const offer = {
          ...doc,
          offeredTurn: clock.currentTurn,
          expiresTurn: clock.currentTurn + PEACE_OFFER_DURATION_TURNS,
        };
        const { insertedId } =
          await getPeaceOffersCollection<OptionalId<PeaceOfferDoc>>(db).insertOne(offer);
        const accepted = await acceptPeace(
          db,
          { ...offer, _id: insertedId },
          liveConflict,
          clock.currentTurn,
          `economy-only:${toCountry}`
        );
        if (!accepted.applied) return errorResponse(409, "That offer could not be accepted.");
        return NextResponse.json({
          success: true,
          offerId: insertedId.toString(),
          status: "accepted",
          warResolved: accepted.resolved,
        });
      });
    }
    const result = await getPeaceOffersCollection<OptionalId<PeaceOfferDoc>>(db).insertOne(doc);

    return NextResponse.json({
      success: true,
      offerId: result.insertedId.toString(),
      expiresTurn: doc.expiresTurn,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
