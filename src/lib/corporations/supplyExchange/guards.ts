import { accountPairMayTrade } from "@/lib/market/producerMarket/accountPairRules";
import type { Db } from "mongodb";
import type { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api/errors";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isCurtained } from "@/lib/constants/commandEconomy";
import { COUNTRY_ORDER } from "@/lib/constants/countries";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commodities";
import type { CountryId } from "@/lib/constants/countries";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CorporateSector } from "@/lib/db/types";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameState } from "@/lib/db/types/gameState";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { buildTradeAffinity } from "@/lib/trade/tradeAffinity";
import { RELATED_PARTY_MESSAGE, resolveRelatedParty } from "./relatedParty";
import {
  buyerCommodityUse,
  supplyAgreementReachProblem,
  supplyReachMessage,
} from "./rules/deliveryReach";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { consumerEconomyShare } from "@/lib/market/producerMarket/consumerEconomyRules";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";

/**
 * Gates shared by every way a supply contract can be opened or changed:
 * propose, counter, amend, accept and take.
 */

/** Feature flag, corporation-actions kill switch and a per-user rate limit. */
export async function requireSupplyExchangeAccess(
  db: Db,
  userId: string
): Promise<NextResponse | null> {
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { supplyAgreementsEnabled: 1 } }
  );
  if (!config?.supplyAgreementsEnabled) {
    return errorResponse(403, "Supply agreements are not enabled.");
  }
  const paused = await requireCorporationActionsEnabled(db);
  if (paused) return paused;
  const limit = checkRateLimit(`supply-agreements:${userId}`, 30, 60000);
  if (!limit.ok) return rateLimitResponse(limit.retryAfter);
  return null;
}

/**
 * Is the lane between two countries closed for this commodity? An embargo in
 * either direction or the iron curtain closes it. Same-country trade is always
 * open. This reads the clearing engine's own affinity function, so a lane the
 * market treats as shut is never open to a contract.
 */
export async function isSupplyLaneClosed(
  db: Db,
  args: {
    supplierCountry: string | undefined;
    buyerCountry: string | undefined;
    commodity: CommodityType;
  }
): Promise<boolean> {
  const { supplierCountry, buyerCountry, commodity } = args;
  if (!supplierCountry || !buyerCountry || supplierCountry === buyerCountry) return false;
  const [world, config] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1, currentYear: 1 } }
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { commandEconomyEnabled: 1 } }
    ),
  ]);
  const turn = world?.currentTurn ?? 0;
  const supplier = supplierCountry as CountryId;
  const buyer = buyerCountry as CountryId;
  const embargoes = await tradeEmbargoesCollection(db)
    .find({
      $and: [
        { $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: turn } }] },
        {
          $or: [
            { sourceCountry: supplier, targetCountry: buyer },
            { sourceCountry: buyer, targetCountry: supplier },
          ],
        },
      ],
    })
    .toArray();
  const curtainedCountries = new Set<string>(
    COUNTRY_ORDER.filter((c) =>
      isCurtained(c, world?.currentYear ?? null, config?.commandEconomyEnabled === true)
    )
  );
  const { affinityFor } = buildTradeAffinity({
    ftaPairs: new Set(),
    blocsByCountry: new Map(),
    tariffs: [],
    embargoes,
    curtainedCountries,
  });
  return affinityFor(commodity, supplier, buyer) <= 0;
}

type GuardedCorp = Corporation;

/**
 * A formalized group may contract internally; unrelated related parties may not.
 * Subsidiary groups currently have one generation, so the pair must be the
 * formalized child and its controlling parent.
 */
function shareFormalizedGroup(a: GuardedCorp, b: GuardedCorp): boolean {
  const isFormalizedChildOf = (child: GuardedCorp, parent: GuardedCorp) => {
    if (child.subsidiaryFormalizedAtTurn == null) return false;
    return getControllingCorporateParent(child)?.corporationId.equals(parent._id) ?? false;
  };
  return isFormalizedChildOf(a, b) || isFormalizedChildOf(b, a);
}

/** Related-party and embargo-lane checks. Returns a player-facing error, or null when clear. */
export async function checkSupplyContractParties(
  db: Db,
  args: { supplier: GuardedCorp; buyer: GuardedCorp; commodity: CommodityType }
): Promise<string | null> {
  const { supplier, buyer, commodity } = args;
  const blocked = new Map([
    [supplier._id.toHexString(), new Set(supplier.blockedTradeCorporationIds ?? [])],
    [buyer._id.toHexString(), new Set(buyer.blockedTradeCorporationIds ?? [])],
  ]);
  if (!accountPairMayTrade(blocked, buyer._id.toHexString(), supplier._id.toHexString())) {
    return "One of these companies has blocked trade with the other.";
  }
  if (resolveRelatedParty(supplier, buyer) && !shareFormalizedGroup(supplier, buyer)) {
    return RELATED_PARTY_MESSAGE;
  }
  if (
    await isSupplyLaneClosed(db, {
      supplierCountry: supplier.countryId,
      buyerCountry: buyer.countryId,
      commodity,
    })
  ) {
    return `Trade in ${commodity} between ${supplier.countryId} and ${buyer.countryId} is closed by an embargo or the iron curtain, so these corporations cannot contract.`;
  }
  return null;
}

/** Fields of a buyer's sectors needed to tell which plants consume a commodity. */
export const REACH_SECTOR_PROJECTION = {
  sectorType: 1,
  stateId: 1,
  mothballed: 1,
  strategyId: 1,
  transitionFromStrategyId: 1,
  transitionStartTurn: 1,
} as const;

/**
 * Refuses a contract the buyer's plants can never take delivery of: no active
 * plant uses the commodity, or a local service names a state where the buyer
 * has none. Returns a player-facing error, or null when delivery is possible.
 */
export async function checkSupplyAgreementReach(
  db: Db,
  args: {
    buyer: Pick<Corporation, "_id">;
    commodity: CommodityType;
    stateId?: string | null;
    readerIsBuyer: boolean;
  }
): Promise<string | null> {
  const [sectors, world, config] = await Promise.all([
    corporateSectorsCollection(db)
      .find({ corporationId: args.buyer._id }, { projection: REACH_SECTOR_PROJECTION })
      .toArray(),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    gameConfigCollection<
      Pick<GameConfig, "producerConsumerEconomyStage" | "producerConsumerEconomyStartTurn">
    >(db).findOne(
      { _id: "default" },
      { projection: { producerConsumerEconomyStage: 1, producerConsumerEconomyStartTurn: 1 } }
    ),
  ]);
  const currentTurn = world?.currentTurn ?? 0;
  const consumerShare = consumerEconomyShare(
    config?.producerConsumerEconomyStage,
    config?.producerConsumerEconomyStartTurn,
    currentTurn
  );
  const problem = supplyAgreementReachProblem({
    commodity: args.commodity,
    stateId: args.stateId,
    buyerUse: buyerCommodityUse(sectors, args.commodity, currentTurn, consumerShare),
  });
  if (!problem) return null;
  return supplyReachMessage(problem, {
    commodityLabel: COMMODITY_LABELS[args.commodity],
    readerIsBuyer: args.readerIsBuyer,
  });
}
