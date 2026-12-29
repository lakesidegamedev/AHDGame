import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { militaryPriceAnchor } from "@/lib/military/procurement";
import {
  defenceContractLotCaps,
  defenceContractWindow,
  defenceSupplierCapShare,
} from "@/lib/military/defenceContractLimits";
import { ensureFederalBudget } from "@/lib/turn/ensureFederalBudget";
import { getGameStateCore } from "@/lib/gameState";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { resolveDefenseLineFrom } from "@/lib/turn/defenseEnvelope";
import { resolveFillEligibility, FILL_REASON_TEXT } from "@/lib/military/defenceFillEligibility";
import {
  encumberAppropriation,
  getDefenseAppropriation,
  releaseEncumbrance,
  uncommittedFrom,
} from "@/lib/db/collections/defenseAppropriation";
import {
  awardContract,
  countLiveBoardOrders,
  listContractsForCorp,
} from "@/lib/db/collections/defenceContracts";
import { releaseDefenceContractLots } from "@/lib/db/collections/defenceProcurementAllocations";
import {
  attachBoardOfferContract,
  claimBoardOffer,
  getBoardOffer,
  reopenBoardOffer,
} from "@/lib/db/collections/defenceBoardOffers";
import { isProcurementBlocked } from "@/lib/military/procurementGate";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { lotProductionCost } from "@/lib/military/defenceLotEconomics";
import { loadDefencePriceRatios } from "@/lib/military/defencePriceRatios";
import { BOARD_MAX_LIVE_ORDERS_PER_CORPORATION, boardOrderRoom, standingFrom } from "./rules";
import { defenceProcurementAllocationsCollection } from "@/lib/db/repositories/defenceProcurementAllocations";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import type { Document } from "mongodb";

/**
 * Signing a posted requirement.
 *
 * The board exists to shorten the path from "the army is short" to "a plant is building",
 * not to relax any of the guards around defence money. Everything a tender award checks is
 * checked here too: domestic supplier, certified plant, price band, window quota and an
 * uncommitted appropriation that actually covers the obligation.
 *
 * Order matters. The offer is claimed FIRST so two companies clicking the same posting
 * resolve to one winner before any money is reserved, and every later failure reopens it.
 */

export type SignBoardOfferResult =
  { ok: true; contractId: string } | { ok: false; status: number; error: string };

export async function signBoardOffer(
  db: Db,
  input: {
    offerId: string;
    corporationId: ObjectId;
    sectorId: string;
    turn: number;
    year: number;
  }
): Promise<SignBoardOfferResult> {
  if (!ObjectId.isValid(input.offerId) || !ObjectId.isValid(input.sectorId)) {
    return { ok: false, status: 400, error: "Invalid id" };
  }
  const offerObjectId = new ObjectId(input.offerId);
  const offer = await getBoardOffer(db, offerObjectId);
  if (!offer || offer.status !== "open" || offer.expiresTurn <= input.turn) {
    return { ok: false, status: 409, error: "That requirement is no longer on the board." };
  }

  const corp = await corporationsCollection(db).findOne({ _id: input.corporationId });
  if (!corp) return { ok: false, status: 404, error: "Corporation not found." };

  const gate = await isProcurementBlocked(db, offer.countryId, input.turn);
  if (gate.blocked) return { ok: false, status: 409, error: gate.reason };

  const sector = await corporateSectorsCollection(db).findOne({
    _id: new ObjectId(input.sectorId),
    corporationId: corp._id,
    sectorType: "defense",
  });
  if (!sector) {
    return {
      ok: false,
      status: 404,
      error: "That defence plant does not belong to this corporation.",
    };
  }

  const fill = resolveFillEligibility({
    corp,
    sector,
    countryId: offer.countryId,
    currentYear: input.year,
    component: offer.component,
  });
  if (!fill.eligible) {
    return { ok: false, status: 409, error: FILL_REASON_TEXT[fill.reason ?? "no_materiel_line"] };
  }
  if (fill.gradeCeiling < offer.grade) {
    return {
      ok: false,
      status: 409,
      error:
        `This order calls for grade ${offer.grade} materiel and this corporation can currently ` +
        `build grade ${fill.gradeCeiling}. Improve its defence research first.`,
    };
  }

  const standing = await supplierStanding(db, corp._id, offer.countryId);
  if (standing < offer.minStanding) {
    return {
      ok: false,
      status: 409,
      error:
        `This programme needs supplier standing ${offer.minStanding} and this corporation is at ` +
        `${standing}. Deliver existing orders on time to rebuild it.`,
    };
  }

  // Checked before money is touched: a supplier at its ceiling should not strip a posting off
  // the board only to fail on quota.
  const liveBoardOrders = await countLiveBoardOrders(db, corp._id);
  if (boardOrderRoom(liveBoardOrders) === 0) {
    return {
      ok: false,
      status: 409,
      error:
        `This corporation is already holding ${BOARD_MAX_LIVE_ORDERS_PER_CORPORATION} board ` +
        "orders. Deliver one before signing another.",
    };
  }

  const budget = await ensureBudget(db, offer.countryId);
  if (!budget) {
    return { ok: false, status: 409, error: "This country has no national budget yet." };
  }
  const defenceLine = resolveDefenseLineFrom(budget);
  const anchor = militaryPriceAnchor(budget?.gdp ?? null, budget?.militaryPriceBaselineGdp);
  if (anchor == null) {
    return { ok: false, status: 409, error: "This country has no usable defence price anchor." };
  }
  const value = offer.lots * offer.pricePerLot;
  const caps = defenceContractLotCaps(defenceLine, 1).procurementNotional;

  // Bond (deposit) the supplier posts at signing: 15% of the estimated build cost at current
  // input prices. Filters out corporations that cannot afford to build the order at all.
  // Refunded proportionally as lots are delivered; forfeited on cancellation or termination.
  const priceRatios = await loadDefencePriceRatios(db);
  const estimatedUnitCost = lotProductionCost(sector.strategyId, offer.pricePerLot, priceRatios);
  const estimatedBuildCost =
    estimatedUnitCost != null ? Math.round(estimatedUnitCost * offer.lots) : 0;
  const bondAmount = estimatedBuildCost > 0 ? Math.round(estimatedBuildCost * 0.15) : 0;
  if (bondAmount > 0 && (corp.liquidCapital ?? 0) < bondAmount) {
    return {
      ok: false,
      status: 409,
      error:
        "This corporation does not have enough cash to post the bond for this order. " +
        "Estimated build cost is " +
        estimatedBuildCost.toLocaleString("en-US") +
        " and the bond is " +
        bondAmount.toLocaleString("en-US") +
        ".",
    };
  }
  const stateOwned = isStateOwned(corp);
  const supplierCap = caps * defenceSupplierCapShare(stateOwned);

  const appropriation = await getDefenseAppropriation(db, offer.countryId);
  if (uncommittedFrom(appropriation) < value) {
    return {
      ok: false,
      status: 409,
      error:
        "The defence appropriation does not have enough uncommitted money for this order " +
        "right now.",
    };
  }

  const claimed = await claimBoardOffer(db, offerObjectId, corp._id, input.turn);
  if (!claimed) {
    return { ok: false, status: 409, error: "Another company signed that requirement first." };
  }

  const window = defenceContractWindow(offer.countryId, input.turn);
  const reserved = await reserveQuota({
    db,
    windowId: window.id,
    corporationId: corp._id.toHexString(),
    value,
    countryCap: caps,
    supplierCap,
    window,
    countryId: offer.countryId,
  });
  if (!reserved) {
    await reopenBoardOffer(db, offerObjectId);
    return {
      ok: false,
      status: 409,
      error: "This corporation has no procurement allowance left in the current window.",
    };
  }

  if (!(await encumberAppropriation(db, offer.countryId, value))) {
    await releaseDefenceContractLots(db, window.id, corp._id.toHexString(), value);
    await reopenBoardOffer(db, offerObjectId);
    return {
      ok: false,
      status: 409,
      error: "The defence appropriation changed while signing. Try again.",
    };
  }

  let bondDebited = false;
  try {
    // Deduct the bond from the corporation's cash at signing.
    if (bondAmount > 0) {
      const debited = await corporationsCollection(db).updateOne(
        { _id: corp._id, liquidCapital: { $gte: bondAmount } },
        { $inc: { liquidCapital: -bondAmount } }
      );
      if (debited.modifiedCount !== 1) {
        await releaseEncumbrance(db, offer.countryId, value);
        await releaseDefenceContractLots(db, window.id, corp._id.toHexString(), value);
        await reopenBoardOffer(db, offerObjectId);
        return {
          ok: false,
          status: 409,
          error: "This corporation does not have enough cash to post the bond for this order.",
        };
      }
      bondDebited = true;
    }

    const contract = await awardContract(db, {
      countryId: offer.countryId,
      corporationId: corp._id,
      sectorId: sector._id,
      component: offer.component,
      lotsOrdered: offer.lots,
      pricePerLot: offer.pricePerLot,
      awardedTurn: input.turn,
      allocationWindowId: window.id,
      allocatedLots: offer.lots,
      encumberedAmount: value,
      gradeCeiling: offer.grade,
      boardOfferId: offer._id.toHexString(),
      programmeName: offer.name,
      deliveryWindowTurns: offer.windowTurns,
      dueTurn: input.turn + offer.windowTurns,
      activateImmediately: true,
      bondAmount,
    });
    await attachBoardOfferContract(db, offer._id, contract._id);
    return { ok: true, contractId: contract._id.toHexString() };
  } catch (error) {
    if (bondDebited) {
      await corporationsCollection(db).updateOne(
        { _id: corp._id },
        { $inc: { liquidCapital: bondAmount } }
      );
    }
    await releaseEncumbrance(db, offer.countryId, value);
    await releaseDefenceContractLots(db, window.id, corp._id.toHexString(), value);
    await reopenBoardOffer(db, offerObjectId);
    throw error;
  }
}

/**
 * A supplier's standing on one country's work, from a list of its contracts.
 *
 * Derived rather than stored: two more corporation fields would need a migration and a
 * reset rule, and the contracts already record everything standing is made of.
 */
export function standingFromContracts(
  contracts: ReadonlyArray<{
    countryId: string;
    status: string;
    dueTurn?: number;
    completedTurn?: number;
  }>,
  countryId: string
): number {
  let onTime = 0;
  let late = 0;
  for (const contract of contracts) {
    if (contract.countryId !== countryId) continue;
    if (contract.status !== "complete" || contract.dueTurn == null) continue;
    const completed = contract.completedTurn ?? contract.dueTurn;
    if (completed > contract.dueTurn) late++;
    else onTime++;
  }
  return standingFrom({ onTime, late });
}

/** DB-reading form of {@link standingFromContracts}, for a caller with no list in hand. */
export async function supplierStanding(
  db: Db,
  corporationId: ObjectId,
  countryId: string
): Promise<number> {
  return standingFromContracts(await listContractsForCorp(db, corporationId), countryId);
}

/** Reserve window quota for a signed order, guarded on both the country and supplier caps. */
async function reserveQuota(input: {
  db: Db;
  windowId: string;
  corporationId: string;
  value: number;
  countryCap: number;
  supplierCap: number;
  window: { id: string; index: number; startTurn: number; endTurn: number };
  countryId: string;
}): Promise<boolean> {
  const { db, windowId, corporationId, value } = input;
  if (!(value > 0)) return false;
  const field = `supplierAmounts.${corporationId}`;
  const quotas = defenceProcurementAllocationsCollection<Document>(db);
  try {
    await quotas.updateOne(
      { _id: windowId as never },
      {
        $setOnInsert: {
          countryId: input.countryId,
          windowIndex: input.window.index,
          startTurn: input.window.startTurn,
          endTurn: input.window.endTurn,
          countryAmount: 0,
          supplierAmounts: {},
        },
      },
      { upsert: true }
    );
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
  }
  const res = await quotas.updateOne(
    {
      _id: windowId as never,
      $expr: {
        $and: [
          { $lte: [{ $ifNull: ["$countryAmount", 0] }, input.countryCap - value] },
          { $lte: [{ $ifNull: [`$${field}`, 0] }, input.supplierCap - value] },
        ],
      },
    },
    { $inc: { countryAmount: value, [field]: value } }
  );
  return res.modifiedCount > 0;
}

/** The country's budget, healed where the appropriation has never been initialised. */
async function ensureBudget(db: Db, countryId: string) {
  const state = await getGameStateCore(db);
  return ensureFederalBudget(db, countryId as CountryId, state?.preset ?? DEFAULT_SEED_PRESET);
}
