import { getCorpFxRate } from "@/lib/currency/corporationCapital";
import {
  loadStockWithholdingContexts,
  withholdStockReceipt,
} from "@/lib/budget/stockSaleWithholding";
import type { Db, ObjectId } from "mongodb";
import {
  chooseHoldingTerm,
  anchorHoldingPosition,
  positionHoldingTerms,
  takeHoldingShares,
  type HoldingTerm,
} from "@/lib/corporations/rules/holdingTerms";
import { stockSaleTaxReceipt } from "@/lib/corporations/rules/stockTaxReceipt";
import type { Corporation, ShareOrder } from "@/lib/db/types/corporation";
import type { IndexFund } from "@/lib/db/types/indexFund";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { settleBuyOrderFill, checkTotalSharesAfterFill } from "./fillShareOrderSettlement";
import {
  beginShareFillAttempt,
  buildShareFillFingerprint,
  buildShareFillTurnClaimUpdate,
  prepareShareFillClaim,
  settleShareFillAttempt,
  type ShareFillAuditPlan,
} from "./shareFillAudit";
import { recoverShareFillMoneyByFillKey } from "./shareFillMoney";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";

export interface MarketSellParty {
  id: ObjectId;
  name: string;
  collectionName: "characters" | "imperialCharacters";
  homeCurrency: CurrencyCode;
  isImperial: boolean;
}

export type BestBuyOrderFillResult =
  | { filled: false }
  | {
      filled: true;
      orderId: ObjectId;
      shares: number;
      proceedsAnchor: number;
      withheldTaxAnchor: number;
      netProceedsAnchor: number;
      proceedsInHomeCurrency: number;
      pricePerShareLocal: number;
    };

/** Route a complete market sell into the best active fund bid when one can cover it. */
export async function fillBestBuyOrderForMarketSell(input: {
  db: Db;
  corporation: Corporation;
  seller: MarketSellParty;
  shares: number;
  forexEnabled: boolean;
  sellerFxRate: number;
  now: Date;
  turn: number;
  holdingTerm?: HoldingTerm;
}): Promise<BestBuyOrderFillResult> {
  const { db, corporation, seller, shares, forexEnabled, sellerFxRate, now, turn } = input;
  if (!Number.isInteger(shares) || shares <= 0) return { filled: false };

  const candidates = await shareOrdersCollection(db)
    .find({
      corporationId: corporation._id,
      placerFundId: { $exists: true },
      liquidityProvider: true,
      type: "buy",
      status: "open",
      sharesRemaining: { $gte: shares },
    })
    .sort({ pricePerShare: -1, createdAt: 1 })
    .limit(12)
    .toArray();

  const contexts = await loadStockWithholdingContexts(
    db,
    candidates.length ? [{ id: seller.id, collection: seller.collectionName }] : [],
    turn
  );
  const issuerFx = candidates.length ? await getCorpFxRate(db, corporation) : 1;
  for (let order of candidates) {
    if (!order.placerFundId || !(order.escrowAnchor && order.escrowAnchor > 0)) continue;
    const provider = await indexFundsCollection<Pick<IndexFund, "_id" | "name" | "status">>(
      db
    ).findOne({ _id: order.placerFundId, status: "active" });
    if (!provider) continue;

    const prepared = await prepareShareFillClaim(db, order);
    // Converge a prior attempt crashed mid-money before reading balances.
    if (prepared.order.lastShareFillKey) {
      await recoverShareFillMoneyByFillKey(db, prepared.order.lastShareFillKey);
    }
    order = prepared.order;
    const escrowAnchor = order.escrowAnchor;
    if (!(escrowAnchor && escrowAnchor > 0)) continue;
    const remainingShares = order.sharesRemaining - shares;
    const fillFraction = shares / order.sharesRemaining;
    const proceedsAnchor = escrowAnchor * fillFraction;
    if (!Number.isFinite(proceedsAnchor) || proceedsAnchor <= 0) continue;
    const remainingEscrowAnchor = escrowAnchor - proceedsAnchor;
    const remainingEscrowLocal = Math.max(0, order.escrowAmount - shares * order.pricePerShare);
    const proceedsInHomeCurrency = forexEnabled ? proceedsAnchor * sellerFxRate : proceedsAnchor;
    const holder = corporation.shareholders?.find((row) =>
      seller.isImperial
        ? row.imperialCharacterId?.equals(seller.id)
        : row.characterId?.equals(seller.id)
    );
    const position = positionHoldingTerms(
      anchorHoldingPosition(holder ?? { shares: 0 }, issuerFx),
      turn,
      proceedsAnchor / shares
    );
    const sellerHoldingTerms = takeHoldingShares(
      position,
      shares,
      chooseHoldingTerm(position, input.holdingTerm),
      turn
    ).taken;
    const fillPlan: ShareFillAuditPlan = {
      claimSnapshot: {
        escrowAmount: order.escrowAmount,
        escrowAnchor: order.escrowAnchor,
        holdingTerms: order.holdingTerms,
        previousFillKey: order.lastShareFillKey,
      },
      sellerHoldingTerms,
      stockTax: withholdStockReceipt(
        stockSaleTaxReceipt({
          holdingTerms: sellerHoldingTerms,
          proceedsAnchor,
          proceedsCredited: proceedsInHomeCurrency,
          saleTurn: turn,
          assessmentTurn: turn + 1,
        }),
        contexts.get(seller.collectionName + ":" + seller.id.toHexString())
      ),
      version: 1,
      orderIdHex: order._id.toHexString(),
      corpIdHex: corporation._id.toHexString(),
      corpCcy: corporation.liquidCurrencyCode,
      orderType: "buy",
      shares,
      pricePerShare: order.pricePerShare,
      totalAnchor: proceedsAnchor,
      turn,
      nowIso: now.toISOString(),
      preClaimRemaining: order.sharesRemaining,
      filler: {
        idHex: seller.id.toHexString(),
        collection: seller.collectionName,
        name: seller.name,
        homeCurrency: seller.homeCurrency,
        imperial: seller.isImperial,
      },
      fillerAmount: proceedsInHomeCurrency,
      placerKind: "fund",
      placerIdHex: order.placerFundId!.toHexString(),
      placerName: provider.name,
      fundTx: false,
      moneyCommitted: false,
    };
    const fillKey = await beginShareFillAttempt(
      db,
      fillPlan,
      buildShareFillFingerprint({
        orderId: order._id,
        fillerId: seller.id,
        shares,
        pricePerShare: order.pricePerShare,
      })
    );
    const claimed = await shareOrdersCollection(db).findOneAndUpdate(
      {
        _id: order._id,
        status: "open",
        sharesRemaining: order.sharesRemaining,
        escrowAnchor: order.escrowAnchor,
        activeShareFillKey: { $exists: false },
      },
      buildShareFillTurnClaimUpdate({
        remainingShares,
        remainingEscrowLocal,
        remainingEscrowAnchor,
        status: remainingShares === 0 ? "filled" : "open",
        fillKey,
        now,
      }),
      { returnDocument: "after" }
    );
    if (!claimed) {
      await settleShareFillAttempt(db, fillKey, "failed", "share-fill:claim-never-landed");
      continue;
    }

    const restoreClaimedOrder = async (): Promise<void> => {
      const restoreUpdate: {
        $set: Record<string, unknown>;
        $unset?: Record<string, "" | 1 | true>;
      } = {
        $unset: { activeShareFillKey: "" },
        $set: {
          sharesRemaining: order.sharesRemaining,
          escrowAmount: order.escrowAmount,
          escrowAnchor: order.escrowAnchor,
          status: order.status,
          updatedAt: new Date(),
          ...(order.lastShareFillKey !== undefined
            ? { lastShareFillKey: order.lastShareFillKey }
            : {}),
        },
      };
      if (order.lastShareFillKey === undefined) {
        restoreUpdate.$unset = { ...restoreUpdate.$unset, lastShareFillKey: "" };
      }
      await shareOrdersCollection(db).updateOne(
        { _id: order._id, activeShareFillKey: fillKey },
        restoreUpdate
      );
    };
    const settlementError = await settleBuyOrderFill({
      db,
      corporation,
      order,
      orderCharacterId: order.characterId,
      buyOrderBuyerCorp: null,
      shares,
      total: proceedsAnchor,
      totalInFillerHome: proceedsInHomeCurrency,
      fillerId: seller.id,
      fillerName: seller.name,
      fillerCollectionName: seller.collectionName,
      fillerHomeCurrency: seller.homeCurrency,
      isImperialFiller: seller.isImperial,
      forexEnabled,
      currentTurn: turn,
      now,
      restoreClaimedOrder,
      fillKey,
      plan: fillPlan,
    });
    if (settlementError) continue;

    await checkTotalSharesAfterFill(db, corporation._id);

    return {
      filled: true,
      orderId: order._id,
      shares,
      proceedsAnchor,
      proceedsInHomeCurrency,
      withheldTaxAnchor:
        (fillPlan.stockTax?.withholding?.walletAmount ?? 0) / (forexEnabled ? sellerFxRate : 1),
      netProceedsAnchor:
        proceedsAnchor -
        (fillPlan.stockTax?.withholding?.walletAmount ?? 0) / (forexEnabled ? sellerFxRate : 1),
      pricePerShareLocal: order.pricePerShare,
    };
  }

  return { filled: false };
}
