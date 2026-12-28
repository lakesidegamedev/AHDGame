/**
 * Parent-initiated minority squeeze-out / full subsidiary buyout (S#506).
 *
 * Lets a controlling parent (>50% voting power, <100% equity) buy out all
 * remaining minority shareholders and public float at the statutory fair
 * buyout price, converting the subsidiary into a 100% wholly-owned private
 * subsidiary while leaving the subsidiary corporation intact.
 */
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import {
  loadReservedCorporatePositions,
  resolveControllingCorporateParent,
} from "@/lib/corporations/reservedCorporateHoldings";
import { controllerTransferBarrierError } from "@/lib/corporations/commands/acquisitions/controllerTransferBarrier";
import {
  anchorToCorpCapital,
  anchorToCorpLiquidCapital,
  corpCapitalToAnchor,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";
import {
  bankNavFloorPerShareAnchor,
  takeoverBankNav,
} from "@/lib/corporations/commands/takeovers/rules/bankNavFloor";
import { referenceValuation } from "@/lib/corporations/commands/acquisitions/referenceValuation";
import { hasPendingGroupTransitionBetween } from "../groupTransitionGuard";
import {
  computeSubsidiaryMinorityBuyoutQuote,
  type SubsidiaryMinorityBuyoutQuote,
} from "../rules/minorityBuyout";
import { executeMinorityFreezeOutBuyout } from "./groupRestructuring";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { reconcileGroupDivestitureForCorporation } from "@/lib/corporations/mergerReview/divestiture";

export interface SubsidiaryMinorityBuyoutPreview extends SubsidiaryMinorityBuyoutQuote {
  parentCorporationId: string;
  parentName: string;
  parentCurrency: string;
  subCurrency: string;
  unitPriceSubLocal: number;
  totalCostParentLocal: number;
  parentLiquidCapitalLocal: number;
}

export interface SubsidiaryMinorityBuyoutActor {
  callerUserId: ObjectId;
  callerCharacterId?: string | null;
}

async function resolveParentAndQuote(
  db: Db,
  sub: Corporation,
  actor: SubsidiaryMinorityBuyoutActor
): Promise<
  | {
      ok: true;
      parent: Corporation;
      preview: SubsidiaryMinorityBuyoutPreview;
    }
  | { ok: false; status: number; error: string }
> {
  if (sub.countryOwnerId) {
    return fail("National corporations cannot be bought out via minority squeeze-out.", 400);
  }
  const controlling = await resolveControllingCorporateParent(db, sub);
  if (!controlling) {
    return fail("This corporation does not have a controlling parent corporation.", 403);
  }
  const parent = await corporationsCollection(db).findOne({ _id: controlling.corporationId });
  if (!parent) {
    return fail("Controlling parent corporation not found.", 404);
  }
  if (
    !isCeoActor(parent, {
      userId: actor.callerUserId.toString(),
      activeCharacterId: actor.callerCharacterId,
    })
  ) {
    return fail(
      "Only the controlling parent corporation's CEO can execute a minority buyout.",
      403
    );
  }
  if (parent.countryOwnerId) {
    return fail("National corporations cannot initiate minority buyouts.", 403);
  }
  if (parent.acquisitionSettlementId || sub.acquisitionSettlementId) {
    return fail("An acquisition settlement is already in progress. Try again shortly.", 409);
  }
  if (await hasPendingGroupTransitionBetween(db, parent, sub)) {
    return fail(
      "A group merger or sector transfer is already in progress for this subsidiary.",
      409
    );
  }

  const [fxByCurrency, assetFloor, reservedPositions] = await Promise.all([
    loadFxRatesByCurrency(db),
    referenceValuation(db, sub),
    loadReservedCorporatePositions(db, sub._id),
  ]);
  const parentCurrency = resolveCorpLiquidCurrencyCode(parent) ?? "USD";
  const subCurrency = resolveCorpLiquidCurrencyCode(sub) ?? "USD";
  const parentFx = fxRateForCorpFromMap(parent, fxByCurrency);
  const subFx = fxRateForCorpFromMap(sub, fxByCurrency);

  const sharePriceAnchor = corpCapitalToAnchor(sub.sharePrice ?? 0, subCurrency, subFx);

  let bankNavFloorAnchor = 0;
  const activeCharter = sub.bankCharter?.status === "active" ? sub.bankCharter : null;
  if (activeCharter) {
    try {
      const bankCurrency = activeCharter.currency;
      let playerDepositsAreLiabilities = false;
      try {
        const bankingPolicy = await loadBankingPolicy(db);
        playerDepositsAreLiabilities = bankCurrency
          ? savingsReadsAuthoritative(bankingPolicy, bankCurrency)
          : false;
      } catch {
        playerDepositsAreLiabilities = false;
      }
      const navAnchor = corpCapitalToAnchor(
        takeoverBankNav(activeCharter, { playerDepositsAreLiabilities }),
        bankCurrency,
        bankCurrency ? (fxByCurrency.get(bankCurrency) ?? 1) : 1
      );
      bankNavFloorAnchor = bankNavFloorPerShareAnchor({
        bankNavAnchor: navAnchor,
        totalShares: sub.totalShares ?? 0,
      });
    } catch {
      bankNavFloorAnchor = 0;
    }
  }

  const directParentShares = (sub.shareholders ?? [])
    .filter((holder) => holder.corporationId?.equals(parent._id))
    .reduce((sum, holder) => sum + Math.max(0, holder.shares), 0);
  const reservedParentShares = reservedPositions
    .filter((row) => row.corporationId.equals(parent._id))
    .reduce((sum, row) => sum + Math.max(0, row.shares), 0);
  const parentShares = directParentShares + reservedParentShares;
  const parentLiquidCapitalAnchor = corpLiquidCapitalToAnchor(
    parent.liquidCapital ?? 0,
    parent,
    parentFx
  );

  const quote = computeSubsidiaryMinorityBuyoutQuote({
    totalShares: sub.totalShares ?? 0,
    parentShares,
    parentVotingPct: controlling.ownershipPct,
    publicFloat: sub.publicFloat ?? 0,
    sharePriceAnchor,
    assetFloorTotalAnchor: assetFloor.minimumPriceAnchor,
    bankNavFloorPerShareAnchor: bankNavFloorAnchor,
    parentLiquidCapitalAnchor,
  });

  const totalCostParentLocal = Math.ceil(
    anchorToCorpLiquidCapital(quote.totalCostAnchor, parent, parentFx)
  );
  const unitPriceSubLocal =
    Math.round(anchorToCorpCapital(quote.unitPriceAnchor, subCurrency, subFx) * 100) / 100;

  return {
    ok: true,
    parent,
    preview: {
      ...quote,
      parentCorporationId: parent._id.toString(),
      parentName: parent.name,
      parentCurrency,
      subCurrency,
      unitPriceSubLocal,
      totalCostParentLocal,
      parentLiquidCapitalLocal: Math.round(parent.liquidCapital ?? 0),
    },
  };
}

/**
 * Quote the statutory minority squeeze-out cost for a subsidiary without
 * mutating state.
 */
export async function quoteSubsidiaryMinorityBuyout(
  db: Db,
  input: {
    sub: Corporation;
    callerUserId: ObjectId;
    callerCharacterId?: string | null;
  }
): Promise<SubsidiaryCommandResult<{ quote: SubsidiaryMinorityBuyoutPreview }>> {
  const resolved = await resolveParentAndQuote(db, input.sub, input);
  if (!resolved.ok) return resolved;
  return { ok: true, quote: resolved.preview };
}

/**
 * Atomically buy out all remaining minority shareholders and public float of
 * `sub` from the controlling parent's treasury, converting `sub` into a 100%
 * wholly-owned private subsidiary.
 */
export async function executeSubsidiaryMinorityBuyout(
  db: Db,
  input: {
    sub: Corporation;
    callerUserId: ObjectId;
    callerCharacterId?: string | null;
    turn: number;
    now: Date;
  }
): Promise<
  SubsidiaryCommandResult<{
    paidAnchor: number;
    paidParentLocal: number;
    parentCurrency: string;
    minoritySharesBought: number;
    nowWhollyOwned: true;
  }>
> {
  const resolved = await resolveParentAndQuote(db, input.sub, input);
  if (!resolved.ok) return resolved;
  const { parent, preview } = resolved;

  const barrierError = await controllerTransferBarrierError(db, parent, input.turn, input.now);
  if (barrierError) {
    return fail(barrierError, 403);
  }

  if (!preview.eligible) {
    return fail(preview.reason ?? "This subsidiary is not eligible for a minority buyout.", 400);
  }
  if (!preview.affordable) {
    return fail(
      `Insufficient parent corporate funds. Buyout requires ${preview.totalCostParentLocal.toLocaleString()} ${preview.parentCurrency}.`,
      400
    );
  }

  const opKey = `sub-minority-buyout:${parent._id.toHexString()}:${input.sub._id.toHexString()}:${new ObjectId().toHexString()}`;
  const settled = await executeMinorityFreezeOutBuyout(
    db,
    parent,
    input.sub,
    preview.totalCostAnchor,
    input.turn,
    input.now,
    opKey,
    { convertToPrivate: true }
  );
  if (!settled.ok) return settled;

  await reconcileGroupDivestitureForCorporation(db, parent._id).catch(() => undefined);

  return {
    ok: true,
    paidAnchor: settled.paidAnchor,
    paidParentLocal: preview.totalCostParentLocal,
    parentCurrency: preview.parentCurrency,
    minoritySharesBought: preview.minorityShares,
    nowWhollyOwned: true,
  };
}
