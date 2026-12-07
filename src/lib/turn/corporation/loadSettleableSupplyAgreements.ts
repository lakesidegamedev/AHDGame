/**
 * Load the live supply agreements one corporation turn settles, after retiring
 * the ones whose cancellation notice has expired.
 *
 * Split out of the corporation turn so the agreement bookkeeping (scope keys,
 * the legacy state-local guard, the grandfather stamp) has one home.
 */

import type { Db, ObjectId } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import type { Corporation } from "@/lib/db/types/corporation";
import { supplyAgreementsExpiredNotification } from "@/lib/corporations/supplyExchange/notifications";
import { createNotifications } from "@/lib/notifications";
import { clampAgreementPremium, type SupplyAgreement } from "@/lib/db/types/supplyAgreement";
import {
  isStateScopedCommodity,
  supplyAgreementRequiresState,
  supplyAgreementScopeKey,
} from "@/lib/market/commodityMarketScope";
import { migrateStateScopedSupplyAgreements } from "./migrateStateScopedSupplyAgreements";
import type { SettleableSupplyAgreement } from "./settleSupplyAgreements";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";
import type { Document } from "mongodb";
import { logger } from "@/lib/observability/logger";
import { corporationExitsCollection } from "@/lib/db/repositories/corporationExits";

/**
 * Keys a located sector's output is credited under for contract settlement:
 * always the bare commodity (corporation-wide contracts), plus
 * `commodity@stateId` when the commodity is state-scoped and the sector has a
 * state, so a state contract is measured against that state's plants alone.
 */
export function contractScopeKeysFor(
  commodity: CommodityType,
  stateId: string | undefined
): string[] {
  if (stateId && supplyAgreementRequiresState(commodity)) {
    return [commodity, supplyAgreementScopeKey(commodity, stateId)];
  }
  return [commodity];
}

type LiveAgreementDoc = {
  _id: ObjectId;
  supplierCorpId: ObjectId;
  buyerCorpId: ObjectId;
  commodity: CommodityType;
  stateId?: string;
  volumeCap: number;
  pricePremium?: number;
  priceMode?: SupplyAgreement["priceMode"];
  fixedUnitPrice?: number;
  lastMarketUnitPrice?: number;
  lastContractUnitPrice?: number;
  volumeCapBasis?: SupplyAgreement["volumeCapBasis"];
  lastDeliveryTurn?: number;
  lastDeliveredUnits?: number;
  lastBuyerConsumptionUnits?: number;
  previousDeliveryTurn?: number;
  previousDeliveredUnits?: number;
  previousBuyerConsumptionUnits?: number;
  lastDamagesNoticeTurn?: number;
};

async function notifyExpiredAgreements(
  db: Db,
  expired: Pick<SupplyAgreement, "_id" | "supplierCorpId" | "buyerCorpId" | "commodity">[]
): Promise<void> {
  try {
    const corpIds = [...new Set(expired.flatMap((a) => [a.supplierCorpId, a.buyerCorpId]))];
    const corps = await corporationsCollection<Pick<Corporation, "_id" | "userId">>(db)
      .find({ _id: { $in: corpIds } }, { projection: { userId: 1 } })
      .toArray();
    const byId = new Map(corps.map((c) => [c._id.toString(), c]));
    // One insertMany for the whole expiry pass, and one alert per corporation
    // rather than per agreement: a 48-turn contract book retires a large batch
    // of agreements together.
    const endedByCorp = new Map<string, { _id: ObjectId; commodity: CommodityType }[]>();
    for (const a of expired) {
      for (const id of [a.supplierCorpId, a.buyerCorpId]) {
        const key = id.toString();
        const list = endedByCorp.get(key) ?? [];
        list.push({ _id: a._id!, commodity: a.commodity });
        endedByCorp.set(key, list);
      }
    }
    const inputs = [...endedByCorp.entries()].flatMap(([corpId, agreements]) => {
      const recipient = byId.get(corpId);
      const input = recipient
        ? supplyAgreementsExpiredNotification({ recipient, agreements })
        : null;
      return input ? [input] : [];
    });
    await createNotifications(inputs);
  } catch (err) {
    logger.error("loadSettleableSupplyAgreements", "Expiry notifications failed", err);
  }
}

export async function loadSettleableSupplyAgreements(args: {
  db: Db;
  turn: number;
  now: Date;
}): Promise<{
  agreements: SettleableSupplyAgreement[];
  /**
   * True while a LEGACY agreement for a state-local commodity (one signed
   * before contracts named their state) is still live. Such a contract has no
   * state identity and must finish under the legacy national book rather than
   * being silently reinterpreted or broken mid-contract. A state-scoped
   * agreement never trips this.
   */
  legacyStateLocalAgreementLive: boolean;
}> {
  const { db, turn, now } = args;
  // Fixed-term contracts stop before settlement on their expiration turn.
  // Cancellation notices use the same retirement pass below, so both kinds of
  // contract are removed from the live settlement book before it is read.
  const expiringFilter = {
    status: { $in: ["active", "cancelling"] as SupplyAgreement["status"][] },
    expiresAtTurn: { $lte: turn },
  };
  const expiring = await supplyAgreementsCollection(db)
    .find(expiringFilter, {
      projection: { supplierCorpId: 1, buyerCorpId: 1, commodity: 1, status: 1 },
    })
    .toArray();
  await supplyAgreementsCollection(db).updateMany(expiringFilter, {
    $set: { status: "cancelled", updatedAt: now },
    $unset: { cancelEffectiveTurn: "" },
  });
  if (expiring.length > 0) await notifyExpiredAgreements(db, expiring);

  // C6: a contract under NOTICE keeps delivering and settling until its
  // effective turn. Retire the ones whose notice has run out first, then load
  // everything still live. Ordering matters, a contract that expires this
  // turn must not settle again.
  const agreementMigration = await migrateStateScopedSupplyAgreements({
    agreements: supplyAgreementsCollection(db),
    turn,
    now,
  });
  if (agreementMigration.noticeServed > 0 || agreementMigration.pendingCancelled > 0) {
    logger.info(
      "corporationTurn",
      `Retiring corporation-wide state-local agreements: ` +
        `${agreementMigration.noticeServed} given notice, ` +
        `${agreementMigration.pendingCancelled} pending withdrawn`
    );
  }
  const docs = await supplyAgreementsCollection<Document>(db)
    .find<LiveAgreementDoc>(
      { status: { $in: ["active", "cancelling"] } },
      {
        projection: {
          supplierCorpId: 1,
          buyerCorpId: 1,
          commodity: 1,
          stateId: 1,
          volumeCap: 1,
          pricePremium: 1,
          priceMode: 1,
          fixedUnitPrice: 1,
          lastMarketUnitPrice: 1,
          lastContractUnitPrice: 1,
          volumeCapBasis: 1,
          lastDeliveryTurn: 1,
          lastDeliveredUnits: 1,
          lastBuyerConsumptionUnits: 1,
          previousDeliveryTurn: 1,
          previousDeliveredUnits: 1,
          previousBuyerConsumptionUnits: 1,
          lastDamagesNoticeTurn: 1,
        },
      }
    )
    .toArray();

  let legacyStateLocalAgreementLive = false;
  const agreements: SettleableSupplyAgreement[] = [];
  // A missing row alone is not proof of an exit. Require the durable exit
  // record too, and retain a restored corporation even if its old exit remains.
  const counterparties = new Map<string, ObjectId>();
  for (const agreement of docs) {
    for (const id of [agreement.supplierCorpId, agreement.buyerCorpId]) {
      counterparties.set(id.toString(), id);
    }
  }
  const exits =
    counterparties.size > 0
      ? await corporationExitsCollection(db)
          .find({ _id: { $in: [...counterparties.values()] } }, { projection: { _id: 1 } })
          .toArray()
      : [];
  const restored =
    exits.length > 0
      ? await corporationsCollection(db)
          .find({ _id: { $in: exits.map((exit) => exit._id) } }, { projection: { _id: 1 } })
          .toArray()
      : [];
  const restoredIds = new Set(restored.map((corp) => corp._id.toString()));
  const departed = exits.filter((exit) => !restoredIds.has(exit._id.toString()));
  const departedIds = new Set(departed.map((exit) => exit._id.toString()));
  const obsolete = docs.filter(
    (agreement) =>
      departedIds.has(agreement.supplierCorpId.toString()) ||
      departedIds.has(agreement.buyerCorpId.toString())
  );
  if (obsolete.length > 0) {
    await supplyAgreementsCollection(db).updateMany(
      {
        _id: { $in: obsolete.map((agreement) => agreement._id) },
        status: { $in: ["active", "cancelling"] },
        $or: [
          { supplierCorpId: { $in: departed.map((exit) => exit._id) } },
          { buyerCorpId: { $in: departed.map((exit) => exit._id) } },
        ],
      },
      { $set: { status: "cancelled", updatedAt: now }, $unset: { cancelEffectiveTurn: "" } }
    );
  }
  for (const a of docs) {
    if (departedIds.has(a.supplierCorpId.toString()) || departedIds.has(a.buyerCorpId.toString()))
      continue;
    if (isStateScopedCommodity(a.commodity) && !a.stateId) {
      legacyStateLocalAgreementLive = true;
    }
    agreements.push({
      agreementId: a._id?.toString(),
      supplierCorpId: a.supplierCorpId.toString(),
      buyerCorpId: a.buyerCorpId.toString(),
      commodity: a.commodity,
      ...(a.stateId ? { stateId: a.stateId } : {}),
      volumeCap: Math.max(0, a.volumeCap ?? 0),
      pricePremium: clampAgreementPremium(a.pricePremium ?? 0),
      lastMarketUnitPrice: a.lastMarketUnitPrice,
      lastContractUnitPrice: a.lastContractUnitPrice,
      ...(a.priceMode === "fixed" || a.priceMode === "indexed"
        ? {
            priceMode: a.priceMode,
            ...(a.priceMode === "fixed" ? { fixedUnitPrice: a.fixedUnitPrice ?? 0 } : {}),
          }
        : {}),
      // Shortfall damages only apply to contracts whose `volumeCap` was
      // checked against scaled plant capacity when it was signed. Contracts
      // predating that check carry no basis, so they settle their price
      // premium as usual and are grandfathered out of the damages leg, see
      // the stamp in corporations/commands/supplyAgreements.
      shortfallEligible: a.volumeCapBasis === "scaledCapacity",
      lastDeliveryTurn: a.lastDeliveryTurn,
      lastDeliveredUnits: a.lastDeliveredUnits,
      lastBuyerConsumptionUnits: a.lastBuyerConsumptionUnits,
      previousDeliveryTurn: a.previousDeliveryTurn,
      previousDeliveredUnits: a.previousDeliveredUnits,
      previousBuyerConsumptionUnits: a.previousBuyerConsumptionUnits,
      lastDamagesNoticeTurn: a.lastDamagesNoticeTurn,
    });
  }
  if (legacyStateLocalAgreementLive) {
    logger.warn(
      "corporationTurn",
      "State-local clearing deferred: a legacy state-local supply agreement is still live"
    );
  }
  return { agreements, legacyStateLocalAgreementLive };
}
