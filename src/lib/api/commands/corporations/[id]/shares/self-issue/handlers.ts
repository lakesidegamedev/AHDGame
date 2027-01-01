import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { NextResponse } from "next/server";
import { creditShares, creditSharesToImperial } from "@/lib/corporations/shareholderOps";
import * as Sentry from "@sentry/nextjs";
import { getDb } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { selfIssueSharesSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { subsidiaryIssuanceBlockReason } from "@/lib/corporations/subsidiaries/issuanceGuard";
import { CEO_SELF_ISSUANCE_PREMIUM, MAX_SELF_ISSUANCE_PERCENT } from "@/lib/constants/corporations";
import type { Corporation } from "@/lib/db/types/corporation";

import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  getHomeCurrency,
  loadCharacterFxRate,
  type PersonalWealthHolder,
} from "@/lib/currency/characterFunds";
import { getCachedGameStateCore } from "@/lib/gameState";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
} from "@/lib/currency/corporationCapital";
import { autoConvertForPurchase } from "@/lib/currency/autoConvert";
import { recordShareTrade } from "@/lib/corporations/shareTradeHistory";
import { resolveShareExecutionPrice } from "@/lib/corporations/marketExecution";
import { referenceValuation } from "@/lib/corporations/commands/acquisitions/referenceValuation";
import { computeAccountedShares } from "@/lib/corporations/shareInvariant";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { emitTx } from "@/lib/financialTxLog/emit";
import {
  atomicallyDebitCharacterCash,
  refundCharacterCash,
  atomicallyDebitImperialCash,
  refundImperialCash,
} from "@/lib/financialTxLog/atomicCashGuard";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { usersCollection } from "@/lib/db/repositories/users";
import { corporationVotesCollection } from "@/lib/db/repositories/corporationVotes";
import { shareListingsCollection } from "@/lib/db/repositories/shareListings";

interface RouteParams {
  params: Promise<{ id: string }>;
}

async function restoreIssuanceCooldown(
  db: Awaited<ReturnType<typeof getDb>>,
  corporation: Corporation
) {
  const updatedAt = new Date();

  if (corporation.lastShareIssuance) {
    await corporationsCollection(db).updateOne(
      { _id: corporation._id },
      {
        $set: {
          lastShareIssuance: corporation.lastShareIssuance,
          updatedAt,
        },
      }
    );
    return;
  }

  await corporationsCollection(db).updateOne(
    { _id: corporation._id },
    {
      $unset: { lastShareIssuance: "" },
      $set: { updatedAt },
    }
  );
}

/**
 * POST /api/corporations/[id]/shares/self-issue
 * CEO buys newly issued shares at 15% above the current execution price.
 * Money comes from CEO's cashOnHand and goes into corporation's liquidCapital.
 * New shares are added to the CEO's shareholder entry (dilutes other shareholders).
 */
export async function POST(request: Request, { params }: RouteParams) {
  const ledgerFailures = new Set<unknown>();
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/shares/self-issue:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, selfIssueSharesSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { shares } = parsed.data;
    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (db) => {
      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;
      const corpGuard = await requireCorporationActionsEnabled(db);
      if (corpGuard) return corpGuard;

      const resolved = await resolveCorporation(db, id);
      if (!resolved.ok) return resolved.response;
      const { corporation } = resolved;

      const ceoCheck = requireCeo(corporation, auth.user);
      if (ceoCheck) return ceoCheck;

      const subBlock = subsidiaryIssuanceBlockReason(corporation);
      if (subBlock) return errorResponse(403, subBlock);

      const openShareholderVote = await corporationVotesCollection(db).findOne(
        { corporationId: corporation._id, status: "open" },
        { projection: { _id: 1 } }
      );
      if (openShareholderVote) {
        return errorResponse(400, "Cannot issue shares while a shareholder vote is open");
      }

      // Cap self-issuance at MAX_SELF_ISSUANCE_PERCENT of outstanding shares
      const currentShares = corporation.totalShares ?? 10_000_000;
      const maxShares = Math.floor((MAX_SELF_ISSUANCE_PERCENT / 100) * currentShares);
      if (shares > maxShares) {
        return errorResponse(
          400,
          `Cannot self-issue more than ${MAX_SELF_ISSUANCE_PERCENT}% of outstanding shares (${maxShares.toLocaleString()} shares max)`
        );
      }

      const corpFxRate = await getCorpFxRate(db, corporation);
      const valuation = await referenceValuation(db, corporation);
      const refFloorAnchorPerShare =
        currentShares > 0 &&
        Number.isFinite(valuation.minimumPriceAnchor) &&
        valuation.minimumPriceAnchor > 0
          ? valuation.minimumPriceAnchor / currentShares
          : 0;
      const refFloorLocalPerShare =
        refFloorAnchorPerShare > 0
          ? anchorToCorpLiquidCapital(refFloorAnchorPerShare, corporation, corpFxRate)
          : 0;
      const executionPrice = Math.max(
        resolveShareExecutionPrice(corporation),
        refFloorLocalPerShare
      );
      const pricePerShare = executionPrice * (1 + CEO_SELF_ISSUANCE_PREMIUM);
      // sharePrice is stored in the corp's liquidCurrencyCode (v0.2.6); totalCost
      // in the corp's local currency, which we also normalize to ₳ (`totalCost`)
      // for the downstream home-currency deduction math.
      const totalCostLocal = shares * pricePerShare;
      const totalCost = corpLiquidCapitalToAnchor(totalCostLocal, corporation, corpFxRate);

      // Resolve character type
      const userDoc = await usersCollection(db).findOne({ _id: new ObjectId(auth.user.userId) });
      const isImperialMode =
        userDoc?.activeCharacterType === "imperial" && !!userDoc?.activeImperialCharacterId;

      let ceoCharId: ObjectId;
      let ceoCharName: string;
      let homeCurrency: import("@/lib/constants/currencies").CurrencyCode;
      let collectionName: "characters" | "imperialCharacters";

      const forexEnabled = await isForexEnabled();

      if (isImperialMode) {
        const imperial = await imperialCharactersCollection(db).findOne({
          _id: userDoc!.activeImperialCharacterId!,
          userId: new ObjectId(auth.user.userId),
        });
        if (!imperial) {
          return errorResponse(404, "Imperial character not found");
        }
        ceoCharId = imperial._id;
        ceoCharName = imperial.name;
        collectionName = "imperialCharacters";
        homeCurrency = getHomeCurrency(
          imperial,
          (await getCachedGameStateCore(db))?.preset ?? DEFAULT_SEED_PRESET
        );
      } else {
        const characterQuery = userDoc?.activeCharacterId
          ? { _id: userDoc.activeCharacterId, userId: new ObjectId(auth.user.userId) }
          : { userId: new ObjectId(auth.user.userId) };
        const character = await charactersCollection(db).findOne(characterQuery);
        if (!character) {
          return errorResponse(404, "Character not found");
        }
        ceoCharId = character._id;
        ceoCharName = character.name;
        collectionName = "characters";
        homeCurrency = getHomeCurrency(
          character,
          (await getCachedGameStateCore(db))?.preset ?? DEFAULT_SEED_PRESET
        );
      }

      // Cost is in ₳; convert to CEO's home currency before deducting.
      let charFxRate = 1.0;
      if (forexEnabled) {
        const fxResult = await loadCharacterFxRate(db, homeCurrency);
        if (!fxResult.ok) {
          return errorResponse(503, "Exchange rate unavailable, try again shortly");
        }
        charFxRate = fxResult.rate;
      }
      const totalCostInHome = forexEnabled ? totalCost * charFxRate : totalCost;

      // Load fresh document for balance check and optional multi-currency consolidation
      let ceoDoc = await db.collection(collectionName).findOne({ _id: ceoCharId });

      if (forexEnabled && ceoDoc) {
        const gs = await gameStateCollection(db).findOne({ _id: "current" });
        const convertResult = await autoConvertForPurchase(db, {
          character: ceoDoc as PersonalWealthHolder & { _id: ObjectId },
          requiredCurrency: homeCurrency,
          requiredAmount: totalCostInHome,
          turn: gs?.currentTurn ?? 0,
          forexEnabled,
          collectionName,
        });
        if (!convertResult.success) {
          return errorResponse(400, convertResult.error);
        }
        ceoDoc = await db.collection(collectionName).findOne({ _id: ceoCharId });
      }

      if (!ceoDoc) {
        return errorResponse(404, "Character not found");
      }

      const now = new Date();
      const ISSUANCE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

      const cooldownQuery = corporation.lastShareIssuance
        ? {
            _id: corporation._id,
            $or: [
              { lastShareIssuance: null },
              {
                lastShareIssuance: {
                  $lte: new Date(Date.now() - ISSUANCE_COOLDOWN_MS),
                },
              },
            ],
          }
        : { _id: corporation._id };

      const totalCostInCorpCapital = anchorToCorpLiquidCapital(totalCost, corporation, corpFxRate);

      const cooldownResult = await corporationsCollection(db).findOneAndUpdate(
        cooldownQuery as never,
        { $set: { lastShareIssuance: now, updatedAt: now } },
        { returnDocument: "after" }
      );

      if (!cooldownResult) {
        const elapsed = corporation.lastShareIssuance
          ? Date.now() - new Date(corporation.lastShareIssuance).getTime()
          : 0;
        const remaining = Math.ceil((ISSUANCE_COOLDOWN_MS - elapsed) / 1000 / 60 / 60);
        return errorResponse(
          429,
          `Share issuance is limited to once per 24 hours. Try again in ${remaining}h.`
        );
      }

      // Atomic balance-gated debit on the CEO's wallet. Replaces the read-then-
      // write pattern that allowed concurrent self-issue requests to over-deduct
      // (or, worse, to leave shares + corp liquidCapital credited while the CEO's
      // cash silently failed to deduct — the same shape as the bond-buy bug).
      const debitResult =
        collectionName === "imperialCharacters"
          ? await atomicallyDebitImperialCash(
              db,
              ceoCharId,
              homeCurrency,
              totalCostInHome,
              forexEnabled
            )
          : await atomicallyDebitCharacterCash(
              db,
              ceoCharId,
              homeCurrency,
              totalCostInHome,
              forexEnabled
            );

      if (!debitResult.ok) {
        // Cooldown was already taken — best-effort revert so a failed buy
        // doesn't lock the CEO out of self-issuance for 24h. If there was a
        // prior issuance timestamp, restore it; otherwise unset the field.
        await restoreIssuanceCooldown(db, corporation);
        return errorResponse(
          400,
          `Insufficient personal funds. Need ${totalCostInHome.toLocaleString(undefined, { minimumFractionDigits: 2 })} ${homeCurrency}.`
        );
      }

      let issuanceCommitted = false;
      try {
        // Credit shares to CEO's shareholder entry AND increment totalShares in one atomic write.
        const credit =
          collectionName === "imperialCharacters" ? creditSharesToImperial : creditShares;
        const credited = await credit(
          db,
          corporation._id,
          ceoCharId,
          shares,
          {
            $inc: {
              totalShares: shares,
              liquidCapital: totalCostInCorpCapital,
              shareIssuanceProceeds: totalCostInCorpCapital,
            },
            $set: { updatedAt: now },
          },
          { pricePerShare: totalCost / shares, holdingChange: { turn: await getCurrentTurn(db) } }
        );
        if (!credited) throw new Error("Share issuance changed before it could be committed");
        issuanceCommitted = true;
      } catch (err) {
        if (collectionName === "imperialCharacters") {
          await refundImperialCash(db, ceoCharId, homeCurrency, totalCostInHome, forexEnabled);
        } else {
          await refundCharacterCash(db, ceoCharId, homeCurrency, totalCostInHome, forexEnabled);
        }
        await restoreIssuanceCooldown(db, corporation);
        throw err;
      }
      void issuanceCommitted;

      // Re-read the fresh corp to both report the true post-op totalShares and
      // verify the share invariant: totalShares must still equal
      // shareholders + publicFloat + open listings + open debited sell orders.
      // If it drifts, shares have silently been added or lost — report to
      // Sentry so we can trace the next "shares disappeared" claim.
      const freshCorp = await corporationsCollection(db).findOne({ _id: corporation._id });
      const newTotalShares =
        freshCorp?.totalShares ?? (corporation.totalShares ?? 10_000_000) + shares;

      if (freshCorp) {
        const [openListings, openSellOrders] = await Promise.all([
          shareListingsCollection(db)
            .find({ corporationId: corporation._id, status: "open" })
            .toArray(),
          shareOrdersCollection(db)
            .find({
              corporationId: corporation._id,
              type: "sell",
              status: "open",
              $or: [{ placerCorporationId: { $exists: true } }, { sharesDebitedAtCreation: true }],
            })
            .toArray(),
        ]);
        const accounted = computeAccountedShares(freshCorp, openListings, openSellOrders);
        if (accounted !== newTotalShares) {
          Sentry.captureMessage("self-issue share invariant drift", {
            level: "error",
            tags: { module: "corp/self-issue" },
            extra: {
              corporationId: corporation._id.toString(),
              ceoCharacterId: ceoCharId.toString(),
              issuedShares: shares,
              newTotalShares,
              accounted,
              drift: accounted - newTotalShares,
            },
          });
        }
      }

      // Audit trail: matches the issue/buy/sell routes. Without this row, a
      // player reporting "my CEO purchase deleted my shares" leaves no
      // evidence of the actual before/after movement. `to` points at the CEO
      // so the shares tab's history panel shows who received the issuance.
      const toParty = isImperialMode
        ? { imperialCharacterId: ceoCharId, name: ceoCharName }
        : { characterId: ceoCharId, name: ceoCharName };
      const tradeRecorded = await recordShareTrade(db, {
        corporationId: corporation._id,
        kind: "issuance",
        turn: await getCurrentTurn(db),
        shares,
        pricePerShareAnchor: totalCost / shares,
        from: null,
        to: toParty,
        corpCurrencyCode: corporation.liquidCurrencyCode,
        note: `CEO self-issued ${shares.toLocaleString()} shares at ${(CEO_SELF_ISSUANCE_PREMIUM * 100).toFixed(0)}% premium`,
      });

      if (tradeRecorded === "failed")
        throw new Error("Share issuance audit could not be committed");

      // Personal financial ledger: distinct stock_self_issue type now available
      // in the FinancialTxType union (Phase 2). Pre-fix this was emitted as
      // `stock_trade_buy` with `meta.selfIssuance: true`, which made it hard to
      // separate genuine market buys from CEO-paid issuances in admin queries.
      // The legacy meta flag is retained for downstream consumers still keying
      // on it until they migrate.
      await Sentry.withScope(async (scope) => {
        scope.setTag("module", "corp/self-issue/ledger");
        await emitTx(db, {
          type: "stock_self_issue",
          turn: await getCurrentTurn(db),
          createdAt: now,
          subjectType: "character",
          subjectId: ceoCharId,
          subjectName: ceoCharName,
          amount: -totalCostInHome,
          balanceAfter: debitResult.newBalance,
          currencyCode: homeCurrency,
          counterpartyType: "corporation",
          counterpartyId: corporation._id,
          counterpartyName: corporation.name,
          meta: {
            corporationId: corporation._id.toString(),
            shares,
            pricePerShare,
            selfIssuance: true,
            premium: CEO_SELF_ISSUANCE_PREMIUM,
            imperial: collectionName === "imperialCharacters",
          },
        }).catch((error) => {
          ledgerFailures.add(error);
          throw error;
        });
      });

      return NextResponse.json({
        success: true,
        sharesIssued: shares,
        totalCost: Math.round(totalCost * 100) / 100,
        pricePerShare: Math.round(pricePerShare * 10000) / 10000,
        premium: `${(CEO_SELF_ISSUANCE_PREMIUM * 100).toFixed(0)}%`,
        newTotalShares,
        proceedsToCorpration: Math.round(totalCost * 100) / 100,
      });
    });
  } catch (error) {
    // The ledger captures failures before propagating them to abort the transaction.
    if (ledgerFailures.has(error)) return errorResponse(500, "Internal server error");
    return handleRouteError(error);
  }
}
