import { foreignOperationBlocked } from "@/lib/corporations/foreignOperations/admission";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";
import { effectiveNppListingPrice } from "@/lib/corporations/rules/nppListingFloor";
import { sectorSalePriceRefusal } from "@/lib/corporations/sectorSaleRelatedParty";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { afterCommit } from "@/lib/db/sessionDb";
import { controllerTransferBarrierError } from "../acquisitions/controllerTransferBarrier";
/**
 * Buy a sector that the seller corp has listed for sale.
 *
 * Body: { buyerCorporationId: string }
 *
 * - Buyer corp's `liquidCapital` is debited and the seller's credited, each in
 *   its home currency, converted through ₳ at current FX rates.
 * - Sector ownership transfers to the buyer. Revenue and currentGrowthCost are
 *   stored in the HOST-state currency, invariant to ownership, so they carry
 *   over unchanged (no re-denomination).
 * - If the buyer already operates that sector type in that state, the purchased
 *   sector is merged in: revenue and workers summed, profit margin
 *   revenue-weighted, then the purchased doc is deleted.
 */
import { NextResponse } from "next/server";
import { isPrivateEnterpriseBlocked } from "@/lib/economy/queries/privateEnterpriseGate";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { applyBrandFacilityLoss } from "@/lib/corporations/brandFacilityLoss";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { rejectWhileTurnProcessing } from "./turnGuard";
import { parseJsonBody } from "@/lib/api/validate";
import { schemas } from "@/lib/api/validate";
import { OPERATING_SECTOR_TYPE_LABELS, type CorporationType } from "@/lib/constants/corporations";
import {
  anchorToCorpLiquidCapital,
  getCorpFxRate,
  getSectorHostFxRate,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { safeDistributeConversionSpread } from "@/lib/currency/marketMaker";
import { sectorFxSpreadBetween } from "@/lib/currency/sectorFxSpread";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { atomicallyDebitCorpLiquidCapital } from "@/lib/financialTxLog/atomicCashGuard";
import { emitTx } from "@/lib/financialTxLog/emit";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { logEconomicAction } from "@/lib/corporations/economicActionLog";
import { createNotification } from "@/lib/notifications";
import { isCorporateSectorDuplicateKey } from "@/lib/corporations/sectorLocation";
import { mergeSectorPlantFields } from "@/lib/corporations/sectorTransferCapex";
import { quotePurchaseConversion, applyPurchaseConversion } from "./purchaseConversion";
import { settlesThroughSecuredSale } from "@/lib/corporations/sectorSalePurchaseQuote";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { clampProductionPolicy } from "@/lib/utils/productionPolicy";
import { buySecuredConstructionProperty } from "@/lib/banking/constructionSale";
import {
  hasProtectedConstructionProperty,
  unprotectedConstructionPropertyFilter,
} from "@/lib/corporations/securedConstructionProperty";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { reconcileGroupDivestitureForCorporation } from "@/lib/corporations/mergerReview/divestiture";
import { MAX_NPC_SECTOR_PREMIUM_PERCENT } from "@/lib/corporations/rules/npcSectorOffer";
import { npcSectorSellerAccepts, quoteNpcSectorOffer } from "./npcSectorOfferQuote";

const buySectorSchema = z.object({
  buyerCorporationId: schemas.objectId,
  expectedPriceAnchor: z.number().finite().positive().optional(),
  npcOffer: z
    .object({
      premiumPercent: z.number().int().min(0).max(MAX_NPC_SECTOR_PREMIUM_PERCENT),
      quotedTurn: z.number().int().nonnegative(),
      worldEpoch: z.string().optional(),
      totalLocal: z.number().finite().positive(),
    })
    .optional(),
  expectedConversion: z
    .object({
      from: z.string(),
      to: z.string(),
      siteId: schemas.objectId,
      costLocal: z.number().finite().nonnegative(),
      currency: z.string(),
      turns: z.number().int().nonnegative(),
      totalLocal: z.number().finite().positive(),
    })
    .strict()
    .optional(),
});

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

export async function buyListedSector(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`sector-buy:${auth.user.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const turnBusy = await rejectWhileTurnProcessing();
    if (turnBusy) return turnBusy;

    const { id, sectorId } = await params;
    const parsed = await parseJsonBody(request, buySectorSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { buyerCorporationId, expectedPriceAnchor, npcOffer } = parsed.data;

    if (!ObjectId.isValid(sectorId)) {
      return errorResponse(400, "Invalid sector ID");
    }

    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      const corpGuard = await requireCorporationActionsEnabled(db);
      if (corpGuard) return corpGuard;

      const sellerResolved = await resolveCorporation(db, id);
      if (!sellerResolved.ok) return sellerResolved.response;
      const seller = sellerResolved.corporation;

      const buyer = await corporationsCollection(db).findOne({
        _id: new ObjectId(buyerCorporationId),
      });
      if (!buyer) {
        return errorResponse(404, "Buyer corporation not found");
      }

      if (buyer._id.equals(seller._id)) {
        return errorResponse(400, "A corporation cannot buy its own sector");
      }

      if (!isCeoActor(buyer, auth.user)) {
        return errorResponse(403, "You must be the CEO of the buying corporation");
      }

      let sector = await corporateSectorsCollection(db).findOne({ _id: new ObjectId(sectorId) });
      const securedClaim = sector?.constructionFinancing;
      const saleRetry =
        securedClaim?.borrowerId === String(seller._id) &&
        securedClaim.sale?.buyerId === String(buyer._id);
      if (!sector || (!sector.corporationId.equals(seller._id) && !saleRetry)) {
        return errorResponse(404, "Sector not found");
      }

      const directQuote =
        npcOffer &&
        !saleRetry &&
        (await quoteNpcSectorOffer(db, seller, sector, npcOffer.premiumPercent));
      if (
        npcOffer &&
        (!directQuote ||
          directQuote.quotedTurn !== npcOffer.quotedTurn ||
          directQuote.worldEpoch !== npcOffer.worldEpoch ||
          directQuote.priceAnchor !== expectedPriceAnchor)
      ) {
        return errorResponse(409, "The sector offer changed. Get a fresh quote.");
      }
      if (directQuote) sector = { ...sector, forSale: directQuote.listing };
      const purchaseClaim = {
        _id: sector._id,
        corporationId: seller._id,
        forSale: directQuote ? null : { $ne: null },
      };

      if (!saleRetry && !directQuote && sector.forSale) {
        const [listingHostFxRate, listingPlantsEnabled] = await Promise.all([
          getSectorHostFxRate(db, sector, seller),
          getMarketSystemModeForDb(db).then((mode) => marketAtLeast(mode, "plants")),
        ]);
        const repriced = effectiveNppListingPrice({
          seller,
          sector,
          hostFxRate: listingHostFxRate,
          plantsEnabled: listingPlantsEnabled,
        });
        if (repriced.repriced) {
          sector = {
            ...sector,
            forSale: {
              ...sector.forSale,
              priceAnchor: repriced.priceAnchor,
              suggestedPriceAnchor: Math.max(
                sector.forSale.suggestedPriceAnchor ?? 0,
                repriced.priceAnchor
              ),
              npvAnchor: repriced.npvAnchor,
            },
          };
        }
      }

      if (!saleRetry && sector.forSale) {
        if (!Number.isFinite(sector.forSale.priceAnchor) || sector.forSale.priceAnchor <= 0)
          return errorResponse(400, "Listing price is invalid; ask the seller to relist.");
        const requiresPriceConfirmation = sector.forSale.suggestedPriceAnchor !== undefined;
        if (
          (requiresPriceConfirmation || expectedPriceAnchor !== undefined) &&
          expectedPriceAnchor !== sector.forSale.priceAnchor
        ) {
          return errorResponse(409, "Confirm the current listing price before buying this sector.");
        }
        const relatedPriceError = await sectorSalePriceRefusal(db, seller, buyer, sector.forSale);
        if (relatedPriceError) return errorResponse(403, relatedPriceError);
      }

      if (!saleRetry) {
        if (buyer.acquisitionSettlementId || seller.acquisitionSettlementId)
          return errorResponse(409, "A company is settling an acquisition. Try again shortly.");
        const turn = await getCurrentTurn(db);
        const transferRestriction = await controllerTransferBarrierError(
          db,
          buyer,
          turn,
          new Date()
        );
        if (transferRestriction) return errorResponse(403, transferRestriction);
        const host = await statesCollection(db).findOne(
          { _id: sector.stateId },
          { projection: { countryId: 1 } }
        );
        if (!host?.countryId) return errorResponse(409, "The operating region is unavailable.");
        if (
          await foreignOperationBlocked(db, {
            corporationId: buyer._id,
            hostCountryId: host.countryId,
            sectorType: sector.sectorType,
            currentTurn: turn,
            change: "acquire_site",
          })
        )
          return errorResponse(
            403,
            "This country restricts your company from acquiring operations in this industry."
          );
      }

      // If the buyer already operates this sector type in this state, allow the
      // purchase but merge the acquired sector into the existing one rather than
      // transferring it (which would violate the unique index).
      const existingBuyerSector =
        saleRetry || !sector.forSale
          ? null
          : await corporateSectorsCollection(db).findOne({
              corporationId: buyer._id,
              stateId: sector.stateId,
              sectorType: sector.sectorType,
            });
      const expected = parsed.data.expectedConversion;
      let conversionLocal = 0;
      let conversionAnchor = 0;
      if (!saleRetry && sector.forSale) {
        const conversion = await quotePurchaseConversion(db, buyer, sector, existingBuyerSector);
        if (conversion?.error !== undefined) return errorResponse(409, conversion.error);
        if (conversion && existingBuyerSector) {
          const { terms } = conversion;
          if (
            !expected ||
            expectedPriceAnchor !== sector.forSale.priceAnchor ||
            expected.siteId !== terms.siteId ||
            expected.from !== terms.from ||
            expected.to !== terms.to ||
            expected.currency !== terms.currency ||
            expected.costLocal !== terms.costLocal ||
            expected.turns !== terms.turns
          )
            return errorResponse(409, "Refresh and confirm the current strategy conversion cost.");
          const applied = await applyPurchaseConversion(
            db,
            buyer,
            sector,
            existingBuyerSector,
            conversion
          );
          if (applied.error !== undefined) return errorResponse(409, applied.error);
          sector = applied.sector;
          conversionLocal = terms.costLocal;
          conversionAnchor = conversion.pricing.quote.retoolCost;
        } else if (expected)
          return errorResponse(409, "The sites changed. Refresh the purchase quote.");
      }

      if (saleRetry || settlesThroughSecuredSale(securedClaim)) {
        if (
          !saleRetry &&
          (await isPrivateEnterpriseBlocked(db, sector.countryId ?? seller.countryId))
        )
          return errorResponse(
            403,
            "This market is state-controlled and closed to private acquisition."
          );
        const result = await buySecuredConstructionProperty({
          db,
          sectorId: sector._id,
          borrowerId: seller._id,
          buyerId: buyer._id,
          turn: await getCurrentTurn(db),
        });
        if (!result.ok) return errorResponse(409, result.error);
        const totalLocal = result.quote.buyerCostLocal + conversionLocal;
        if (!saleRetry && expected && expected.totalLocal !== totalLocal)
          return errorResponse(409, "The total changed. Refresh the quote.");
        invalidateSectorSnapshotCache(db);
        return NextResponse.json({
          success: true,
          priceAnchor: result.quote.priceAnchor,
          priceInBuyerCapital: totalLocal,
          conversionLocal,
          priceInSellerCapital: result.quote.ownerProceeds,
          buyerCurrency: result.quote.buyerCurrency,
          sellerCurrency: securedClaim?.currency,
          principalRepaid: result.quote.principalRepaid,
          merged: !!result.quote.mergeIntoSectorId,
          message: result.quote.mergeIntoSectorId
            ? "Property acquired and merged into your existing site; secured principal paid before seller proceeds."
            : "Property acquired; secured principal paid before seller proceeds.",
        });
      }
      if (hasProtectedConstructionProperty(sector)) {
        return errorResponse(
          409,
          "This sector has secured construction and cannot be acquired yet"
        );
      }
      if (securedClaim && !["released", "cancelled"].includes(securedClaim.status))
        return errorResponse(
          409,
          "Resolve the pending construction request before selling its site."
        );
      if (!sector.forSale) {
        return errorResponse(400, "Sector is not currently listed for sale");
      }

      // Keyed on the SECTOR's country, not the buyer's: a foreign private corp
      // must not acquire production inside a planned economy either.
      const sectorCountryId = sector.countryId ?? seller.countryId;
      if (await isPrivateEnterpriseBlocked(db, sectorCountryId)) {
        return errorResponse(
          403,
          "This market is state-controlled under a command economy and is closed to private companies. Pick a state with a market economy."
        );
      }

      if (existingBuyerSector && hasProtectedConstructionProperty(existingBuyerSector))
        return errorResponse(
          409,
          "Your existing site in this state has an active secured construction loan. Repay or finish it before merging another site here."
        );

      const priceAnchor = sector.forSale.priceAnchor;

      // Pull live FX rates for both sides — the seller and buyer can be on
      // different home currencies (forex aware). Each conversion goes through ₳.
      const [buyerFxRate, sellerFxRate] = await Promise.all([
        getCorpFxRate(db, buyer),
        getCorpFxRate(db, seller),
      ]);

      const buyerCurrency = resolveCorpLiquidCurrencyCode(buyer);
      const sellerCurrency = resolveCorpLiquidCurrencyCode(seller);

      // Cross-currency acquisition: the buyer pays the reduced sector FX spread on
      // top of the price (the seller still receives the plain price). Routed below.
      const acqSpread = sectorFxSpreadBetween(
        buyerCurrency as CurrencyCode | null,
        sellerCurrency as CurrencyCode | null,
        priceAnchor
      );
      const priceInBuyerCapital = Math.round(
        anchorToCorpLiquidCapital(priceAnchor + acqSpread.spreadAnchor, buyer, buyerFxRate)
      );
      const totalLocal = priceInBuyerCapital + conversionLocal;
      if (expected && expected.totalLocal !== totalLocal)
        return errorResponse(409, "The total changed. Refresh the quote.");
      const priceInSellerCapital = Math.round(
        anchorToCorpLiquidCapital(priceAnchor, seller, sellerFxRate)
      );

      if (
        !Number.isSafeInteger(priceInBuyerCapital) ||
        priceInBuyerCapital <= 0 ||
        !Number.isSafeInteger(priceInSellerCapital) ||
        priceInSellerCapital <= 0
      )
        return errorResponse(
          400,
          "Listing price cannot be settled in these currencies; ask the seller to relist."
        );

      if (directQuote && npcOffer) {
        if (totalLocal !== npcOffer.totalLocal)
          return errorResponse(409, "The total changed. Refresh the quote.");
        if (!npcSectorSellerAccepts(sectorId, directQuote))
          return errorResponse(
            409,
            "The company declined your offer. Your company was not charged."
          );
      }

      // Atomic balance-gated debit on the buyer's corp. Race-safe: a concurrent
      // bond purchase or share buy from the same corp cannot drain liquidCapital
      // out from under us.
      const buyerDebit = await atomicallyDebitCorpLiquidCapital(db, buyer._id, priceInBuyerCapital);
      if (!buyerDebit.ok) {
        return errorResponse(
          400,
          `Insufficient corporate funds. Need ${priceInBuyerCapital.toLocaleString()} ${
            buyerCurrency ?? "USD"
          } to purchase this sector.`
        );
      }

      const now = new Date();

      // Sector economic fields are stored in the sector's HOST-state currency,
      // which is invariant to ownership — so revenue/growthCost carry over
      // unchanged when the sector changes hands (no seller→buyer re-denomination).
      // Normalize to ₳ at the host rate for the captured-revenue records and merge
      // math below; the stored local values stay in host currency (identity).
      const sectorHostCurrency = resolveSectorHostCurrencyCode(sector, seller);
      const sectorHostFxRate = await getSectorHostFxRate(db, sector, seller);
      const revenueAnchor = readCorpEconomicAnchor(
        sector.revenue,
        sectorHostCurrency,
        sectorHostFxRate
      );
      const newRevenueLocal = Math.round(sector.revenue ?? 0);
      const newGrowthCostLocal = Math.round(sector.currentGrowthCost ?? 0);

      const turn = await getCurrentTurn(db).catch(() => 0);
      const stateDoc = await statesCollection(db).findOne(
        { _id: sector.stateId },
        { projection: { name: 1 } }
      );
      const stateName = stateDoc?.name ?? sector.stateId;
      const sectorLabel =
        OPERATING_SECTOR_TYPE_LABELS[sector.sectorType as CorporationType] ?? sector.sectorType;

      if (existingBuyerSector) {
        // Brand facility-loss (Boeing rule): the seller is losing this sector, so
        // dent its brand proportional to the sector's share of the seller's
        // revenue. Called while the seller still owns it (aggregate includes it).
        // No-op when the seller has no loyalty. Best-effort — loyalty recomputes
        // each turn, so a rare post-call failure self-heals.
        await applyBrandFacilityLoss(db, seller._id, [sector]);

        // ── Merge path ──────────────────────────────────────────────────────────
        // Buyer already owns this sector type in this state. Claim the listing
        // atomically, merge stats into the existing sector, then delete the
        // purchased doc.
        const claimResult = await corporateSectorsCollection(db).updateOne(purchaseClaim, {
          $unset: { forSale: "" },
          $set: { updatedAt: now },
        });
        if (claimResult.matchedCount === 0) {
          return errorResponse(
            409,
            "Listing was unlisted or already sold. Refresh and try another sector."
          );
        }

        // Resolved before the try so the catch's rollback branch sees the same
        // tier the forward merge used.
        const plantsEnabled = marketAtLeast(await getMarketSystemModeForDb(db), "plants");
        try {
          const combinedRevenue = existingBuyerSector.revenue + newRevenueLocal;
          const combinedWorkers = existingBuyerSector.workers + sector.workers;
          const weightedMargin =
            combinedRevenue > 0
              ? (existingBuyerSector.profitMargin * existingBuyerSector.revenue +
                  sector.profitMargin * newRevenueLocal) /
                combinedRevenue
              : existingBuyerSector.profitMargin;
          const combinedGrowthCost =
            (existingBuyerSector.currentGrowthCost ?? 0) + newGrowthCostLocal;
          const weightedProductionPolicyLevel =
            combinedRevenue > 0
              ? clampProductionPolicy(
                  Math.round(
                    ((existingBuyerSector.productionPolicyLevel ?? 0) *
                      existingBuyerSector.revenue +
                      (sector.productionPolicyLevel ?? 0) * newRevenueLocal) /
                      combinedRevenue
                  )
                )
              : (existingBuyerSector.productionPolicyLevel ?? 0);
          const weightedNegativeProductionTurns =
            combinedRevenue > 0
              ? Math.round(
                  ((existingBuyerSector.negativeProductionSustainedTurns ?? 0) *
                    existingBuyerSector.revenue +
                    (sector.negativeProductionSustainedTurns ?? 0) * newRevenueLocal) /
                    combinedRevenue
                )
              : (existingBuyerSector.negativeProductionSustainedTurns ?? 0);

          // The purchased doc is deleted next, so fold its plant state into the
          // survivor first: capacity, build queue, and construction-in-progress the
          // buyer just paid for. `constructionInProgressAnchor` and each order's
          // `costPaidAnchor` are an absolute currency amount and are summed, NOT
          // re-converted through either corp's currency. Gated on plants mode, like
          // every other plant-state writer; unconditional spreading also SUMMED
          // `capitalStock`, a field capital mode re-derives each turn.
          const mergedPlant = plantsEnabled
            ? mergeSectorPlantFields(existingBuyerSector, sector)
            : {};
          const mergeResult = await corporateSectorsCollection(db).updateOne(
            { _id: existingBuyerSector._id, ...unprotectedConstructionPropertyFilter() },
            {
              $set: {
                // Under plants the plant-state fold below is what carries value
                // across the merge; this nameplate is a one-turn placeholder.
                // PLANTS-GATED: restated from merged `capitalStock` next tick.
                revenue: combinedRevenue,
                workers: combinedWorkers,
                profitMargin: weightedMargin,
                currentGrowthCost: combinedGrowthCost,
                productionPolicyLevel: weightedProductionPolicyLevel,
                negativeProductionSustainedTurns: weightedNegativeProductionTurns,
                ...mergedPlant,
                updatedAt: now,
              },
            }
          );
          if (mergeResult.matchedCount !== 1) {
            throw new Error("The buyer's destination sector became secured during the purchase");
          }
          const deleteResult = await corporateSectorsCollection(db).deleteOne({
            _id: sector._id,
            ...unprotectedConstructionPropertyFilter(),
          });
          if (deleteResult.deletedCount !== 1) {
            throw new Error("The listed sector became secured during the purchase");
          }

          const sellerCredit = await corporationsCollection(db).updateOne(
            { _id: seller._id },
            { $inc: { liquidCapital: priceInSellerCapital }, $set: { updatedAt: now } }
          );

          if (sellerCredit.matchedCount !== 1)
            throw new Error("Seller corporation disappeared during purchase");

          await Promise.all([
            emitTx(db, {
              type: "corp_sector_purchase",
              turn,
              createdAt: now,
              subjectType: "corporation",
              subjectId: buyer._id,
              subjectName: buyer.name,
              amount: -priceInBuyerCapital,
              balanceAfter: buyerDebit.newBalance,
              currencyCode: buyerCurrency ?? "USD",
              counterpartyType: "corporation",
              counterpartyId: seller._id,
              counterpartyName: seller.name,
              meta: {
                kind: "sector_purchase_merge",
                sectorId: sector._id.toString(),
                mergedIntoSectorId: existingBuyerSector._id.toString(),
                sectorType: sector.sectorType,
                stateId: sector.stateId,
                stateName,
                sectorLabel,
                priceAnchor,
              },
            }),
            emitTx(db, {
              type: "corp_sector_sale",
              turn,
              createdAt: now,
              subjectType: "corporation",
              subjectId: seller._id,
              subjectName: seller.name,
              amount: priceInSellerCapital,
              balanceAfter: (seller.liquidCapital ?? 0) + priceInSellerCapital,
              currencyCode: sellerCurrency ?? "USD",
              counterpartyType: "corporation",
              counterpartyId: buyer._id,
              counterpartyName: buyer.name,
              meta: {
                kind: "sector_sale",
                sectorId: sector._id.toString(),
                sectorType: sector.sectorType,
                stateId: sector.stateId,
                stateName,
                sectorLabel,
                priceAnchor,
              },
            }),
          ]);

          await logEconomicAction(db, {
            characterId: buyer.ceoId,
            userId: auth.user.userId,
            actionType: "buySector",
            targetState: sector.stateId,
            turn,
            characterName: buyer.name,
            countryId: buyer.countryId,
            // revenueAnchor is the acquired sector's revenue normalized to ₳.
            corpCashCostAnchor: priceAnchor + acqSpread.spreadAnchor + conversionAnchor,
            capturedRevenueAnchor: revenueAnchor,
            currencyCode: buyerCurrency ?? undefined,
            result: {
              success: true,
              message: `${buyer.name} bought ${sectorLabel} sector in ${stateName}`,
            },
          }).catch(() => {});

          await afterCommit(db, async () => {
            await createNotification({
              userId: seller.userId,
              type: "corp_sector_sold",
              title: "Sector Sold",
              message: `Your ${sectorLabel} sector in ${stateName} was purchased by ${buyer.name} for ${priceInSellerCapital.toLocaleString()} ${sellerCurrency ?? "USD"}.`,
              metadata: {
                sectorType: sector.sectorType,
                sectorLabel,
                stateId: sector.stateId.toString(),
                stateName,
                buyerCorporationId: buyer._id.toString(),
                buyerName: buyer.name,
                priceAnchor,
              },
            }).catch(() => undefined);
          });

          if (acqSpread.spreadAnchor > 0 && acqSpread.from && acqSpread.to) {
            await safeDistributeConversionSpread(
              db,
              Math.round(anchorToCorpLiquidCapital(acqSpread.spreadAnchor, buyer, buyerFxRate)),
              acqSpread.from,
              acqSpread.to
            );
          }
          invalidateSectorSnapshotCache(db);
          return NextResponse.json({
            success: true,
            message: `Merged ${sectorLabel} sector in ${stateName} into your existing sector for ${totalLocal.toLocaleString()} ${
              buyerCurrency ?? "USD"
            }.`,
            priceAnchor,
            priceInBuyerCapital: totalLocal,
            conversionLocal,
            priceInSellerCapital,
            spreadPaid: Math.round(
              anchorToCorpLiquidCapital(acqSpread.spreadAnchor, buyer, buyerFxRate)
            ),
            buyerCurrency: buyerCurrency ?? "USD",
            sellerCurrency: sellerCurrency ?? "USD",
            merged: true,
          });
        } catch (error) {
          throw error;
        }
      }

      // ── Transfer path ──────────────────────────────────────────────────────────
      // Buyer does not yet operate this sector type in this state: standard
      // ownership transfer.
      try {
        // Transfer sector ownership atomically. Guard with the seller corp id +
        // forSale presence so a concurrent unlist or another buy attempt can't
        // double-spend the listing.
        try {
          const transferResult = await corporateSectorsCollection(db).updateOne(purchaseClaim, {
            $set: {
              corporationId: buyer._id,
              // PLANTS-GATED: reassign path — the doc keeps its own plant
              // state, and under plants `revenue` is restated from that
              // capacity next turn regardless of the value written here.
              revenue: newRevenueLocal,
              currentGrowthCost: newGrowthCostLocal,
              updatedAt: now,
            },
            $unset: { forSale: "" },
          });
          if (transferResult.matchedCount === 0) {
            return errorResponse(
              409,
              "Listing was unlisted or already sold. Refresh and try another sector."
            );
          }
        } catch (error) {
          if (isCorporateSectorDuplicateKey(error)) {
            return errorResponse(
              400,
              `Your corporation already operates a ${
                OPERATING_SECTOR_TYPE_LABELS[sector.sectorType as CorporationType]
              } sector in this state.`
            );
          }
          throw error;
        }

        // Credit the seller corp's liquidCapital in seller currency.
        const sellerCredit = await corporationsCollection(db).updateOne(
          { _id: seller._id },
          {
            $inc: { liquidCapital: priceInSellerCapital },
            $set: { updatedAt: now },
          }
        );

        if (sellerCredit.matchedCount !== 1)
          throw new Error("Seller corporation disappeared during purchase");

        await Promise.all([
          emitTx(db, {
            type: "corp_sector_purchase",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: buyer._id,
            subjectName: buyer.name,
            amount: -priceInBuyerCapital,
            balanceAfter: buyerDebit.newBalance,
            currencyCode: buyerCurrency ?? "USD",
            counterpartyType: "corporation",
            counterpartyId: seller._id,
            counterpartyName: seller.name,
            meta: {
              kind: "sector_purchase",
              sectorId: sector._id.toString(),
              sectorType: sector.sectorType,
              stateId: sector.stateId,
              stateName,
              sectorLabel,
              priceAnchor,
            },
          }),
          emitTx(db, {
            type: "corp_sector_sale",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: seller._id,
            subjectName: seller.name,
            amount: priceInSellerCapital,
            balanceAfter: (seller.liquidCapital ?? 0) + priceInSellerCapital,
            currencyCode: sellerCurrency ?? "USD",
            counterpartyType: "corporation",
            counterpartyId: buyer._id,
            counterpartyName: buyer.name,
            meta: {
              kind: "sector_sale",
              sectorId: sector._id.toString(),
              sectorType: sector.sectorType,
              stateId: sector.stateId,
              stateName,
              sectorLabel,
              priceAnchor,
            },
          }),
        ]);

        await logEconomicAction(db, {
          characterId: buyer.ceoId,
          userId: auth.user.userId,
          actionType: "buySector",
          targetState: sector.stateId,
          turn,
          characterName: buyer.name,
          countryId: buyer.countryId,
          // priceAnchor + acquisition spread is the buyer's total ₳ (anchor) cost;
          // revenueAnchor is the acquired sector's revenue normalized to ₳.
          corpCashCostAnchor: priceAnchor + acqSpread.spreadAnchor,
          capturedRevenueAnchor: revenueAnchor,
          currencyCode: buyerCurrency ?? undefined,
          result: {
            success: true,
            message: `${buyer.name} bought ${sectorLabel} sector in ${stateName}`,
          },
        }).catch(() => {});

        await afterCommit(db, async () => {
          await reconcileGroupDivestitureForCorporation(db, seller._id).catch(() => undefined);
          await createNotification({
            userId: seller.userId,
            type: "corp_sector_sold",
            title: "Sector Sold",
            message: `Your ${sectorLabel} sector in ${stateName} was purchased by ${buyer.name} for ${priceInSellerCapital.toLocaleString()} ${sellerCurrency ?? "USD"}.`,
            metadata: {
              sectorType: sector.sectorType,
              sectorLabel,
              stateId: sector.stateId.toString(),
              stateName,
              buyerCorporationId: buyer._id.toString(),
              buyerName: buyer.name,
              priceAnchor,
            },
          }).catch(() => undefined);
        });

        if (acqSpread.spreadAnchor > 0 && acqSpread.from && acqSpread.to) {
          await safeDistributeConversionSpread(
            db,
            Math.round(anchorToCorpLiquidCapital(acqSpread.spreadAnchor, buyer, buyerFxRate)),
            acqSpread.from,
            acqSpread.to
          );
        }
        invalidateSectorSnapshotCache(db);
        return NextResponse.json({
          success: true,
          message: `Acquired ${sectorLabel} sector in ${stateName} for ${priceInBuyerCapital.toLocaleString()} ${
            buyerCurrency ?? "USD"
          }.`,
          priceAnchor,
          priceInBuyerCapital,
          priceInSellerCapital,
          spreadPaid: Math.round(
            anchorToCorpLiquidCapital(acqSpread.spreadAnchor, buyer, buyerFxRate)
          ),
          buyerCurrency: buyerCurrency ?? "USD",
          sellerCurrency: sellerCurrency ?? "USD",
        });
      } catch (error) {
        throw error;
      }
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
