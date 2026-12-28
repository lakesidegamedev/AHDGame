import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
/**
 * Share offers reserve purchase funding while awaiting acceptance.
 * submitShareOffer includes the source monetary authority spread in corporate escrow.
 */
import {
  assertForeignControlAllowed,
  assertHorizontalCrossOwnershipAllowed,
  wouldGainControl,
} from "@/lib/mechanicalLaws/guards";
import {
  checkCorpPurchaseReserve,
  corpPurchaseReserveResponse,
} from "@/lib/corporations/operatingReserveGuard";
import { loadForexSpreadStrengths } from "@/lib/currency/euro/quotes";
import { loadEuroMonetaryUnion } from "@/lib/currency/euro/service";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { submitOfferSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { newCharacterTransferBarrierResponse } from "@/lib/api/newCharacterTransferBarrier";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { assertCeoTradeNotBlocked } from "@/lib/corporations/commands/privatization/openVoteGuard";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getHomeCurrency, loadCharacterFxRate } from "@/lib/currency/characterFunds";
import { autoConvertForPurchase } from "@/lib/currency/autoConvert";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  estimateCorpWalletSpend,
  getCorpFxRate,
  loadFxRatesRecord,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { distributeConversionSpread } from "@/lib/currency/marketMaker";
import {
  atomicallyDebitCharacterCash,
  refundCharacterCash,
  atomicallyDebitCorpLiquidCapital,
  refundCorpLiquidCapital,
} from "@/lib/financialTxLog/atomicCashGuard";
import { emitTx } from "@/lib/financialTxLog/emit";
import { CURRENCY_SYMBOLS } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { isPendingShareOfferDuplicateKey } from "@/lib/elections/duplicateKey";
import type { Notification } from "@/lib/db/types/notifications";
import type { ShareOffer } from "@/lib/db/types/shareListings";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { assertCeoAcquisitionWithinCap } from "@/lib/corporations/ceoShareAcquisitionCap";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { checkNegotiatedSale } from "@/lib/corporations/negotiatedSaleGuards";
import { getGameTime } from "@/lib/time/gameTime";
import { settleListingOffer } from "./acceptShareOffer";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import { shareListingsCollection } from "@/lib/db/repositories/shareListings";
import { shareOffersCollection } from "@/lib/db/repositories/shareOffers";

interface RouteParams {
  params: Promise<{ id: string; listingId: string }>;
}

/**
 * POST /api/corporations/[id]/shares/listings/[listingId]/offers
 * Submit a purchase offer on an open listing. Escrow is charged immediately.
 * Price must be 50%–200% of listing.marketPriceAtCreation.
 * Auth: requireBasicAuth — any logged-in user except the seller
 * Errors: 400 (invalid price, expired, own listing), 403 (national corp), 404 (listing not found)
 */
export async function submitShareOffer(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/shareTrading/submitShareOffer:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, listingId } = await params;
    const parsed = await parseJsonBody(request, submitOfferSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { shares, offerAsCorporation } = parsed.data;
    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      let { pricePerShare } = parsed.data;
      const corpGuard = await requireCorporationActionsEnabled(db);
      if (corpGuard) return corpGuard;
      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;

      const resolved = await resolveCorporation(db, id);
      if (!resolved.ok) return resolved.response;
      const { corporation } = resolved;

      if (!ObjectId.isValid(listingId)) {
        return errorResponse(400, "Invalid listing ID");
      }

      const listing = await shareListingsCollection(db).findOne({ _id: new ObjectId(listingId) });

      if (!listing) return errorResponse(404, "Listing not found");
      if (!listing.corporationId.equals(corporation._id)) {
        return errorResponse(404, "Listing not found");
      }
      if (listing.status !== "open") return errorResponse(400, "Listing is not open");
      const listingFence = await shareListingsCollection(db).updateOne(
        {
          _id: listing._id,
          status: "open",
          sharesRemaining: listing.sharesRemaining,
          activeShareFillKey: { $exists: false },
        },
        { $set: { updatedAt: new Date() }, $inc: { offerRevision: 1 } }
      );
      if (listingFence.matchedCount !== 1)
        return errorResponse(409, "Listing changed. Refresh and try again.");
      // Turn-first expiry guard (matches the turn processor) with a Date fallback
      // for legacy listings — so offers can't be submitted to a turn-expired
      // listing during a cron lag before the processor closes it.
      const listingExpired =
        typeof listing.expiresAtTurn === "number"
          ? (await getCurrentTurn(db)) >= listing.expiresAtTurn
          : new Date() >= listing.expiresAt;
      if (listingExpired) return errorResponse(400, "Listing has expired");

      // Fetch listing corp early so price-bound error messages use the correct currency symbol.
      // pricePerShare and marketPriceAtCreation are stored in the corp's liquidCurrencyCode (v0.2.6).
      const listingCorp = await corporationsCollection(db).findOne({ _id: listing.corporationId });
      const listingCorpSym =
        CURRENCY_SYMBOLS[(listingCorp?.liquidCurrencyCode ?? "USD") as CurrencyCode] ?? "₳";

      // Negotiated sale: only the named buyer, every listed share, at the agreed
      // price. The 50%-200% band does not apply; the guards below and the public
      // record on the company page do.
      const negotiated = listing.negotiated;
      if (negotiated) {
        if (offerAsCorporation) {
          return errorResponse(400, "A negotiated sale is bought with your personal funds");
        }
        if (shares !== listing.sharesRemaining) {
          return errorResponse(
            400,
            `This negotiated sale is for all ${listing.sharesRemaining.toLocaleString()} shares`
          );
        }
        pricePerShare = negotiated.pricePerShare;
      }

      // Price bounds: 50%–200% of market price at listing creation
      const priceFloor = listing.marketPriceAtCreation * 0.5;
      const priceCeiling = listing.marketPriceAtCreation * 2.0;
      if (!negotiated && (pricePerShare < priceFloor || pricePerShare > priceCeiling)) {
        return errorResponse(
          400,
          `Offer must be between ${listingCorpSym}${priceFloor.toFixed(4)} and ${listingCorpSym}${priceCeiling.toFixed(4)} per share`
        );
      }

      const character = await getCharacterByUserId(db, auth.user.userId);
      if (!character) return errorResponse(404, "Character not found");

      // The offer escrows cash that pays the seller on accept — a disguised
      // transfer for a fresh account buying a confederate's listing.
      const barrier = await newCharacterTransferBarrierResponse(character);
      if (barrier) return barrier;

      if (negotiated) {
        if (!negotiated.buyerCharacterId.equals(character._id)) {
          return errorResponse(403, "This sale is reserved for another player");
        }
        const seller = await charactersCollection(db).findOne(
          { _id: listing.sellerCharacterId },
          { projection: { _id: 1, userId: 1, name: 1, createdTurn: 1, createdAt: 1 } }
        );
        if (!seller) return errorResponse(404, "Seller not found");
        const gameTime = await getGameTime();
        const guard = await checkNegotiatedSale(
          db,
          seller,
          character,
          gameTime.currentTurn,
          gameTime.effectiveNow.getTime()
        );
        if (!guard.ok) return errorResponse(guard.status, guard.error);
      }

      const tradeLock = await assertCeoTradeNotBlocked(db, corporation, character._id);
      if (tradeLock.blocked) {
        return errorResponse(tradeLock.status, tradeLock.error);
      }

      // Cannot offer on your own listing
      if (listing.sellerCharacterId.toString() === character._id.toString()) {
        return errorResponse(400, "Cannot offer on your own listing");
      }

      // One pending offer per buyer per listing
      const existingOffer = await shareOffersCollection(db).findOne({
        listingId: listing._id,
        buyerCharacterId: character._id,
        status: "pending",
      });
      if (existingOffer) {
        return errorResponse(400, "You already have a pending offer on this listing");
      }

      const now = new Date();
      const currentTurn = await getCurrentTurn(db);

      // CEO self-acquisition cap: a personal buy offer by the corp's own CEO counts
      // against the 10%/120-turn window (open offers are tallied by the guard).
      if (!offerAsCorporation) {
        const ceoCap = await assertCeoAcquisitionWithinCap(
          db,
          corporation,
          character._id,
          "characterId",
          shares,
          currentTurn
        );
        if (ceoCap) return errorResponse(ceoCap.status, ceoCap.error);
      }
      // pricePerShare and listing.marketPriceAtCreation are in the target corp's
      // liquidCurrencyCode (v0.2.6). Store escrowAmount in the same local unit
      // (Option B) so accept-time proceeds/refund math and the turn-level
      // expiry refund are all FX-stable. Wallet deduction uses ₳ as the hop.
      // listingCorp was fetched above for the price-bound currency display.
      const listingCorpFxRate = await getCorpFxRate(db, listingCorp ?? {});
      const escrowAmount = negotiated
        ? negotiated.totalPrice
        : Math.round(shares * pricePerShare * 100) / 100;
      const escrowAnchor = corpLiquidCapitalToAnchor(
        escrowAmount,
        listingCorp ?? {},
        listingCorpFxRate
      );
      const forexEnabled = await isForexEnabled();

      // Cross-currency FX spread a corp pays escrowing a foreign offer — consumed at
      // placement (cancel/reject refunds only escrowAmount, not the markup), so
      // routed to the CB system before returning. Set inside the corp branch.
      let offerFxSpread: { fee: number; from: CurrencyCode; to: CurrencyCode } | null = null;
      // Personal offer id, used to settle a negotiated sale straight away.
      let placedOfferId: ObjectId | null = null;

      if (offerAsCorporation) {
        const placerCorp = await corporationsCollection(db).findOne({
          ceoId: character._id,
          ceoVacant: { $ne: true },
        });
        if (!placerCorp) {
          return errorResponse(
            403,
            "You must be an active CEO to offer on behalf of a corporation"
          );
        }
        if (placerCorp.countryOwnerId) {
          return errorResponse(400, "National corporations cannot hold equity");
        }
        // Cannot offer on a listing created by the same corporation
        if (listing.sellerCorporationId && placerCorp._id.equals(listing.sellerCorporationId)) {
          return errorResponse(400, "Cannot offer on your own corporation's listing");
        }
        if (listingCorp && wouldGainControl(listingCorp, placerCorp._id, shares)) {
          const foreignRejection = await assertForeignControlAllowed(db, placerCorp, listingCorp, {
            viaMarket: true,
          });
          if (foreignRejection)
            return errorResponse(foreignRejection.status, foreignRejection.error);
        }
        if (listingCorp) {
          const crossOwnRejection = await assertHorizontalCrossOwnershipAllowed(
            db,
            placerCorp,
            listingCorp,
            shares
          );
          if (crossOwnRejection) {
            return errorResponse(crossOwnRejection.status, crossOwnRejection.error);
          }
        }
        const placerCurrency = (resolveCorpLiquidCurrencyCode(placerCorp) ?? "USD") as CurrencyCode;
        const targetCurrency = (resolveCorpLiquidCurrencyCode(listingCorp) ??
          "USD") as CurrencyCode;
        const placerFxRate = await getCorpFxRate(db, placerCorp);
        const fxRates = await loadFxRatesRecord(db);
        const escrowEstimate = estimateCorpWalletSpend({
          union: await loadEuroMonetaryUnion(db),
          spreadStrengths: await loadForexSpreadStrengths(db),
          requiredAmount: escrowAmount,
          availableBalance: placerCorp.liquidCapital ?? 0,
          fromCurrency: placerCurrency,
          toCurrency: targetCurrency,
          rates: fxRates,
        });
        if (!escrowEstimate) {
          return errorResponse(503, "Exchange rate unavailable, try again shortly");
        }
        const escrowInPlacerCapital =
          placerCurrency !== targetCurrency
            ? escrowEstimate.spendAmount
            : anchorToCorpLiquidCapital(escrowAnchor, placerCorp, placerFxRate);
        if (placerCurrency !== targetCurrency) {
          offerFxSpread = {
            fee: escrowEstimate.spreadFee,
            from: placerCurrency,
            to: targetCurrency,
          };
        }

        // The offer takes its cash now, as escrow, so the reserve is held here.
        const reserveCheck = await checkCorpPurchaseReserve(db, {
          corporation: placerCorp,
          costLocal: escrowInPlacerCapital,
          confirmed: parsed.data.overrideOperatingReserve === true,
        });
        if (!reserveCheck.ok) return corpPurchaseReserveResponse(reserveCheck);

        // Atomic balance-gated escrow debit on placer corp's liquidCapital.
        const corpDebit = await atomicallyDebitCorpLiquidCapital(
          db,
          placerCorp._id,
          escrowInPlacerCapital
        );
        if (!corpDebit.ok) {
          const placerSym = CURRENCY_SYMBOLS[placerCurrency] ?? "$";
          const targetSym = CURRENCY_SYMBOLS[targetCurrency] ?? "$";
          const needStr = escrowAmount.toLocaleString(undefined, { minimumFractionDigits: 2 });
          const adjustedStr = escrowInPlacerCapital.toLocaleString(undefined, {
            minimumFractionDigits: 2,
          });
          const haveStr = (placerCorp.liquidCapital ?? 0).toLocaleString(undefined, {
            minimumFractionDigits: 2,
          });
          const currencyNote =
            placerCurrency !== targetCurrency
              ? ` (${placerSym}${adjustedStr} ${placerCurrency} incl. FX, corp has ${placerSym}${haveStr} ${placerCurrency})`
              : `, corp has ${placerSym}${haveStr} ${placerCurrency}`;
          return errorResponse(
            400,
            `Insufficient corporation funds for escrow. Need ${targetSym}${needStr}${currencyNote}`
          );
        }

        let offerId: ObjectId;
        try {
          const insertResult = await shareOffersCollection<Omit<ShareOffer, "_id">>(db).insertOne({
            listingId: listing._id,
            corporationId: listing.corporationId,
            buyerCharacterId: character._id,
            buyerCorporationId: placerCorp._id,
            shares,
            pricePerShare,
            escrowAmount,
            status: "pending",
            createdAt: now,
          } as Omit<ShareOffer, "_id">);
          offerId = insertResult.insertedId;
        } catch (err) {
          await refundCorpLiquidCapital(db, placerCorp._id, escrowInPlacerCapital);
          if (isPendingShareOfferDuplicateKey(err)) {
            return errorResponse(400, "You already have a pending offer on this listing");
          }
          throw err;
        }
        try {
          await emitTx(db, {
            type: "share_offer_escrow",
            turn: currentTurn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: placerCorp._id,
            subjectName: placerCorp.name,
            amount: -escrowInPlacerCapital,
            balanceAfter: corpDebit.newBalance,
            currencyCode: resolveCorpLiquidCurrencyCode(placerCorp) ?? "USD",
            counterpartyType: "system",
            counterpartyName: "Private listing escrow",
            meta: {
              listingId: listing._id.toString(),
              corporationId: listing.corporationId.toString(),
              shares,
              pricePerShare,
            },
          });
        } catch (err) {
          await Promise.all([
            shareOffersCollection(db).deleteOne({ _id: offerId, status: "pending" }),
            refundCorpLiquidCapital(db, placerCorp._id, escrowInPlacerCapital),
          ]);
          throw err;
        }
      } else {
        const worldPreset = await getGameStatePresetOrDefault(db);
        const homeCurrency = getHomeCurrency(character, worldPreset);
        let charFxRate = 1.0;
        if (forexEnabled) {
          const fxResult = await loadCharacterFxRate(db, homeCurrency);
          if (!fxResult.ok) {
            return errorResponse(503, "Exchange rate unavailable, try again shortly");
          }
          charFxRate = fxResult.rate;
        }
        const escrowInHome = escrowAnchor * charFxRate;

        // Match public share buys: consolidate other personal wallets into home
        // currency when forex + auto-convert are on, before the escrow debit.
        if (forexEnabled) {
          const convertResult = await autoConvertForPurchase(db, {
            character,
            requiredCurrency: homeCurrency,
            requiredAmount: escrowInHome,
            turn: currentTurn,
            forexEnabled,
          });
          if (convertResult.needed && !convertResult.success) {
            return errorResponse(400, convertResult.error);
          }
        }

        // Atomic balance-gated escrow debit on character cash. Pre-fix used
        // getPersonalBalance() against a cached doc + non-atomic $inc.
        const debitResult = await atomicallyDebitCharacterCash(
          db,
          character._id,
          homeCurrency,
          escrowInHome,
          forexEnabled
        );
        if (!debitResult.ok) {
          return errorResponse(400, "Insufficient funds for escrow");
        }

        let offerId: ObjectId;
        try {
          const insertResult = await shareOffersCollection<Omit<ShareOffer, "_id">>(db).insertOne({
            listingId: listing._id,
            corporationId: listing.corporationId,
            buyerCharacterId: character._id,
            shares,
            pricePerShare,
            escrowAmount,
            status: "pending",
            createdAt: now,
          } as Omit<ShareOffer, "_id">);
          offerId = insertResult.insertedId;
          placedOfferId = offerId;
        } catch (err) {
          await refundCharacterCash(db, character._id, homeCurrency, escrowInHome, forexEnabled);
          if (isPendingShareOfferDuplicateKey(err)) {
            return errorResponse(400, "You already have a pending offer on this listing");
          }
          throw err;
        }
        try {
          await emitTx(db, {
            type: "share_offer_escrow",
            turn: currentTurn,
            createdAt: now,
            subjectType: "character",
            subjectId: character._id,
            subjectName: character.name,
            amount: -escrowInHome,
            balanceAfter: debitResult.newBalance,
            currencyCode: homeCurrency,
            counterpartyType: "system",
            counterpartyName: "Private listing escrow",
            meta: {
              listingId: listing._id.toString(),
              corporationId: listing.corporationId.toString(),
              shares,
              pricePerShare,
            },
          });
        } catch (err) {
          await Promise.all([
            shareOffersCollection(db).deleteOne({ _id: offerId, status: "pending" }),
            refundCharacterCash(db, character._id, homeCurrency, escrowInHome, forexEnabled),
          ]);
          throw err;
        }
      }

      if (negotiated) {
        const placed = placedOfferId
          ? await shareOffersCollection(db).findOne({ _id: placedOfferId })
          : null;
        if (!placed) return errorResponse(500, "Negotiated sale payment was not recorded");
        const settled = await settleListingOffer(db, {
          listing,
          offer: placed,
          sharesToAccept: shares,
          forexEnabled,
        });
        if (!settled.ok) {
          return errorResponse(
            settled.status,
            `${settled.error}. No payment was taken. Refresh and try again.`
          );
        }
        await afterCommit(db, () =>
          (async () => {
            const committedDb = unboundDb(db);
            const sellerChar = await charactersCollection(committedDb).findOne(
              { _id: listing.sellerCharacterId },
              { projection: { userId: 1 } }
            );
            if (!sellerChar) return;
            await notificationsCollection<Omit<Notification, "_id">>(committedDb).insertOne({
              userId: sellerChar.userId,
              type: "share_offer_accepted",
              title: "Your negotiated share sale went through",
              message: `${character.name} paid ${listingCorpSym}${negotiated.totalPrice.toLocaleString()} for ${shares.toLocaleString()} shares of ${listingCorp?.name ?? "your corporation"}`,
              read: false,
              metadata: { listingId: listing._id.toString() },
              createdAt: now,
            } as Omit<Notification, "_id">);
          })().catch(() => undefined)
        );
        return NextResponse.json({ ...settled.body, escrowAmount, negotiated: true });
      }

      // Notify the seller
      await afterCommit(db, () =>
        (async () => {
          const committedDb = unboundDb(db);
          const sellerChar = await charactersCollection(committedDb).findOne(
            { _id: listing.sellerCharacterId },
            { projection: { userId: 1 } }
          );

          if (!sellerChar) return;

          await notificationsCollection<Omit<Notification, "_id">>(committedDb).insertOne({
            userId: sellerChar.userId,
            type: "share_listing_offer_received",
            title: "New offer on your share listing",
            message: `${character.name} offered ${listingCorpSym}${pricePerShare.toFixed(4)}/share for ${shares.toLocaleString()} shares of ${listingCorp?.name ?? "your corporation"}`,
            read: false,
            metadata: { listingId: listing._id.toString() },
            createdAt: now,
          } as Omit<Notification, "_id">);
        })().catch(() => undefined)
      );

      // Offer fully placed — route the corp's escrow FX spread to the CB system.
      if (offerFxSpread) {
        await distributeConversionSpread(
          db,
          offerFxSpread.fee,
          offerFxSpread.from,
          offerFxSpread.to
        );
      }

      return NextResponse.json({
        success: true,
        escrowAmount,
        spreadPaid: offerFxSpread ? Math.round(offerFxSpread.fee * 100) / 100 : 0,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
