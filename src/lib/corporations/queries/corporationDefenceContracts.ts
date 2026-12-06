import { ObjectId, type Db } from "mongodb";
import { listContractsForCorp } from "@/lib/db/collections/defenceContracts";
import { listOpenBoardOffers } from "@/lib/db/collections/defenceBoardOffers";
import { BOARD_BASIS_TEXT } from "@/lib/db/types/defenceBoardOffer";
import { standingFromContracts } from "@/lib/military/procurementBoard/sign";
import {
  BOARD_MAX_LIVE_ORDERS_PER_CORPORATION,
  boardOrderRoom,
  deliveryForecast,
  offerTurnsLeft,
  type DeliveryForecast,
} from "@/lib/military/procurementBoard/rules";
import { componentsForStrategy, gradeCeilingFor } from "@/lib/military/arsenalComponents";
import { rawLotsFromSector } from "@/lib/military/arsenal";
import { lotProductionCost } from "@/lib/military/defenceLotEconomics";
import {
  contractLotsThisTurn,
  defaultFactoryAllocation,
  contractLotProductionCost,
  normalizeGrade,
  DEFENCE_FACTORY_SLOTS_PER_PLANT,
  GRADE_PRICE_SCALE,
} from "@/lib/military/defenceLotEconomics";
import { loadDefencePriceRatios } from "@/lib/military/defencePriceRatios";
import { DEFENCE_CARRY_REASON_TEXT, type DefenceCarryReason } from "@/lib/db/types/defenceContract";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

/** One procurement contract as the supplying CEO sees it. */
export interface CorporationContractView {
  _id: string;
  countryId: string;
  component: string;
  lotsOrdered: number;
  lotsDelivered: number;
  pricePerLot: number;
  status: string;
  /** Turn the order was signed, which anchors the delivery schedule. */
  awardedTurn: number;
  /** Lots this plant would deliver next turn at its current output. */
  projectedLotsPerTurn: number;
  /** Revenue earned so far — lots delivered × the struck price. */
  earned: number;
  /** Whole lots built and banked but not yet shipped, from `deliveryCarry`. */
  lotsBuiltNotDelivered: number;
  /** Fractional part of a lot still accumulating, 0..1. */
  partialLot: number;
  /** Cash actually received across every delivery. */
  amountPaid: number;
  /** What building those lots cost, so the order book shows margin rather than gross. */
  productionCostPaid: number;
  /**
   * Production cost of ONE lot at current input prices, graded to the contract's ceiling so
   * it matches what delivery will actually charge. Null when the plant no longer exists:
   * an unknown cost must render as unknown, not as a free build.
   */
  unitProductionCost: number | null;
  /** Local currency the buyer still has committed against this order. */
  encumberedAmount: number;
  /** Why the last delivery turn banked output instead of shipping it, in plain text. */
  carryReason?: DefenceCarryReason;
  carryReasonText?: string;
  carryReasonTurn?: number;
  /** Turn this order must be fully delivered by. Absent on tenders with no deadline. */
  dueTurn?: number;
  /** Turns from signing to the deadline, as posted, so the deadline is legible afterwards. */
  deliveryWindowTurns?: number;
  /** Turn the last outstanding lot actually arrived, stamped once on completion. */
  completedTurn?: number;
  /** Fee the ministry settled on a late completion, and whether it was collected. */
  lateFee?: number;
  lateFeePaid?: boolean;
  /**
   * When a live order finishes at current output, and what missing the deadline would
   * cost. Absent on orders with no deadline and on closed ones, which carry actuals.
   */
  deadlineForecast?: DeliveryForecast;
  /** Production lines this order holds, and how many the plant has in total. */
  assignedFactories: number;
  totalFactories: number;
  /**
   * Which plant this order is on (CEO-given name, else the host state). Ticket #1149: the
   * line-allocation control is per plant, and without a label a CEO with several defence
   * works reads "4 lines" as "4 plants".
   */
  plantLabel: string;
  /** The grade this order is written for (0..3). */
  gradeCeiling?: number;
  /** Public disclosure that the awarding minister had an interest in this corporation. */
  selfDealing?: {
    basis: "owner" | "shareholding";
    stakeShare: number;
    ministerName?: string;
  };
  /**
   * How a cancelled order ended, from the supplier's side of the desk.
   *
   * A CEO whose contract was torn up needs to know which of the three it was, because the
   * three mean completely different things to them: an offer they never accepted, a plant of
   * their own that stopped building, or a minister who changed their mind and owes them a
   * break fee for it.
   */
  termination?: {
    basis: "withdrawal" | "cause" | "convenience";
    fee: number;
    lotsCancelled: number;
    ministerName?: string;
  };
}

/**
 * One posted requirement on the corporation's national DOD board.
 *
 * Eligibility is decided here, on the same questions the signing route asks, so the board
 * never presents a button that is guaranteed to fail. The route still re-checks everything:
 * a page that is a turn old is not an authority on a plant's research or standing.
 */
export interface CorporationBoardOfferView {
  _id: string;
  name: string;
  component: string;
  grade: number;
  lots: number;
  pricePerLot: number;
  value: number;
  /** Turns from signing to the delivery deadline. */
  windowTurns: number;
  minStanding: number;
  standing: number;
  basis: string;
  basisText: string;
  /** Rush orders pay more and are due sooner. */
  urgency?: string;
  note: string;
  postedTurn: number;
  expiresTurn: number;
  /** Turns left to answer, counting the current one. */
  turnsLeft: number;
  eligible: boolean;
  ineligibleReason?: string;
}

/** A defence plant the CEO could sign against. */
export interface CorporationBoardPlantView {
  _id: string;
  label: string;
  components: string[];
}

export interface CorporationDefenceView {
  contracts: CorporationContractView[];
  /** Open requirements the ministry is posting for this corporation's country. */
  board: CorporationBoardOfferView[];
  /** Defence plants that can be nominated when signing. */
  boardPlants: CorporationBoardPlantView[];
  /** This corporation's standing on its own country's work, 0..100. */
  standing: number;
  /** Offers awaiting this CEO's answer — nothing is built or billed until they respond. */
  pendingCount: number;
  /** The turn the payload was built for, so a schedule can place today on its track. */
  currentTurn: number;
  /** Highest grade this corporation can currently deliver (0..3). */
  gradeCeiling: number;
  /** Total earned from procurement across every contract, live or closed. */
  totalEarned: number;
  /**
   * Earnings NET of what building the materiel cost. The gross figure alone was actively
   * misleading once deliveries carried a production cost: a corporation could take a fat
   * headline number on a contract it lost money on.
   */
  totalNetMargin: number;
  /** Local currency governments still have committed against this corporation's live orders. */
  totalEncumbered: number;
  /** Board requirements this corporation is still building, counting only live orders. */
  liveBoardOrders: number;
  /** Board requirements it may hold at once, so one supplier cannot take the board. */
  boardOrderCap: number;
}

/**
 * A corporation's procurement position: what it is contracted to build, what that is worth,
 * and the ceiling its R&D puts on the quality it can deliver.
 *
 * Deliberately a separate module rather than another block inside
 * `queries/corporationDetail.ts` — that file is 2,000+ lines and grandfathered into the
 * architecture audit's size allowlist with an explicit "do not extend for new code". Adding a
 * new concern there would deepen a decomposition the audit is already asking for.
 */
export async function loadCorporationDefenceContracts(
  db: Db,
  corporationId: ObjectId,
  currentYear: number,
  currentTurn: number
): Promise<CorporationDefenceView> {
  const [contracts, corp] = await Promise.all([
    listContractsForCorp(db, corporationId),
    corporationsCollection(db).findOne({ _id: corporationId }),
  ]);

  const gradeCeiling = corp ? gradeCeilingFor(corp, currentYear) : 0;

  // One read for every defence plant. It answers both board questions at once: whether
  // this corporation can supply a requirement, and which plant a CEO may nominate.
  const defenceSectors = corp
    ? await corporateSectorsCollection(db)
        .find(
          { corporationId, sectorType: "defense" },
          { projection: { strategyId: 1, revenue: 1, displayName: 1, stateId: 1, countryId: 1 } }
        )
        .toArray()
    : [];

  const boardPlants: CorporationBoardPlantView[] = defenceSectors
    .map((sector) => ({
      _id: sector._id.toString(),
      label: sector.displayName?.trim() || sector.stateId || "this plant",
      components: componentsForStrategy(sector.strategyId),
    }))
    .filter((plant) => plant.components.length > 0);
  const supplyable = new Set(boardPlants.flatMap((plant) => plant.components));
  // Map each component to a strategyId so we can estimate production cost at current input prices.
  const strategyForComponent = new Map<string, string>();
  for (const sector of defenceSectors) {
    for (const comp of componentsForStrategy(sector.strategyId)) {
      if (!strategyForComponent.has(comp)) strategyForComponent.set(comp, sector.strategyId);
    }
  }
  // Load price ratios early so the board can show estimated production cost and margin.
  const priceRatios = await loadDefencePriceRatios(db);

  // Reuses the contract list already read above rather than querying it a second time.
  const standing = corp ? standingFromContracts(contracts, corp.countryId) : 100;
  const liveBoardOrders = contracts.filter(
    (contract) =>
      contract.boardOfferId != null &&
      (contract.status === "pending" || contract.status === "active")
  ).length;
  const boardRoom = boardOrderRoom(liveBoardOrders);
  const offers = corp ? await listOpenBoardOffers(db, corp.countryId) : [];
  const board: CorporationBoardOfferView[] = offers.map((offer) => {
    // Same questions the signing route asks, so the board does not offer a dead button.
    const reasons: string[] = [];
    if (!supplyable.has(offer.component)) {
      reasons.push("no plant on a line that builds this component");
    }
    if (gradeCeiling < offer.grade) {
      reasons.push(`research reaches grade ${gradeCeiling} of ${offer.grade}`);
    }
    if (standing < offer.minStanding) {
      reasons.push(`standing is ${standing} of ${offer.minStanding}`);
    }
    if (boardRoom === 0) {
      reasons.push(
        `holding ${liveBoardOrders} of ${BOARD_MAX_LIVE_ORDERS_PER_CORPORATION} board orders`
      );
    }
    return {
      _id: offer._id.toString(),
      name: offer.name,
      component: offer.component,
      grade: offer.grade,
      lots: offer.lots,
      pricePerLot: offer.pricePerLot,
      value: offer.pricePerLot * offer.lots,
      windowTurns: offer.windowTurns,
      minStanding: offer.minStanding,
      standing,
      basis: offer.basis,
      basisText: BOARD_BASIS_TEXT[offer.basis],
      urgency: offer.urgency ?? "standard",
      // Estimated production cost per lot at current input prices, so the CEO can see the
      // expected margin before signing. Null when the price book cannot price the component.
      estimatedCostPerLot: lotProductionCost(
        { costBasis: "margin", pricePerLot: offer.pricePerLot },
        strategyForComponent.get(offer.component) ?? null,
        priceRatios
      ),
      note: offer.note,
      postedTurn: offer.postedTurn,
      expiresTurn: offer.expiresTurn,
      turnsLeft: offerTurnsLeft(offer.expiresTurn, currentTurn),
      eligible: reasons.length === 0,
      ...(reasons.length > 0 ? { ineligibleReason: reasons.join("; ") } : {}),
    };
  });

  // One read for every sector the contracts point at, rather than one per contract.
  const sectorIds = [...new Set(contracts.map((c) => c.sectorId.toString()))];
  const sectors = await corporateSectorsCollection(db)
    .find({ _id: { $in: sectorIds.map((id) => new ObjectId(id)) } })
    .toArray();
  const sectorById = new Map(sectors.map((s) => [s._id.toString(), s]));

  const rows: CorporationContractView[] = contracts.map((c) => {
    const sector = sectorById.get(c.sectorId.toString());
    // Projected output only means something while the plant is still certified for what was
    // ordered; a re-tooled line delivers nothing against this contract.
    const stillCertified =
      sector != null && componentsForStrategy(sector.strategyId).includes(c.component);
    const components = sector ? componentsForStrategy(sector.strategyId) : [];
    const assigned =
      c.assignedFactories ??
      defaultFactoryAllocation(components.length, DEFENCE_FACTORY_SLOTS_PER_PLANT);
    const projected =
      stillCertified && sector ? contractLotsThisTurn(rawLotsFromSector(sector), assigned) : 0;
    const carry = Math.max(0, c.deliveryCarry ?? 0);
    const live = c.status === "active" || c.status === "pending";
    const deadlineForecast =
      live && c.dueTurn != null
        ? deliveryForecast({
            lotsOrdered: c.lotsOrdered,
            lotsDelivered: c.lotsDelivered,
            lotsPerTurn: projected,
            carry,
            currentTurn,
            dueTurn: c.dueTurn,
            pricePerLot: c.pricePerLot,
          })
        : undefined;

    return {
      _id: c._id.toString(),
      countryId: c.countryId,
      component: c.component,
      lotsOrdered: c.lotsOrdered,
      lotsDelivered: c.lotsDelivered,
      pricePerLot: c.pricePerLot,
      status: c.status,
      awardedTurn: c.awardedTurn,
      // A pending offer builds nothing yet; the projection is what it WOULD deliver, which
      // is exactly what a CEO needs to judge it by before answering.
      projectedLotsPerTurn: c.status === "active" || c.status === "pending" ? projected : 0,
      earned: c.amountPaid ?? 0,
      // Built-but-unshipped is the number that used to be invisible. Output banked against a
      // short appropriation looked identical to a plant producing nothing, which is how a
      // destroyed lot went unnoticed for a whole ticket cycle.
      lotsBuiltNotDelivered: Math.floor(carry),
      partialLot: carry - Math.floor(carry),
      amountPaid: c.amountPaid ?? c.lotsDelivered * c.pricePerLot,
      productionCostPaid: c.productionCostPaid ?? 0,
      // The SAME selector the delivery sweep bills through, so the order book states the
      // margin the CEO is actually paid. A pre-#1134 contract shows its old economics because
      // that is what it will settle at.
      unitProductionCost: sector
        ? (contractLotProductionCost(c, sector.strategyId, priceRatios) ?? 0) *
          GRADE_PRICE_SCALE[normalizeGrade(c.gradeCeiling)]
        : null,
      encumberedAmount: c.encumberedAmount ?? 0,
      // Carry reasons explain why a LIVE order did not move this turn. Older completed rows
      // can retain a reason stamped before their final delivery, so never present that stale
      // diagnostic as a current funding failure.
      ...(c.status === "active" && c.carryReason
        ? {
            carryReason: c.carryReason,
            carryReasonText: DEFENCE_CARRY_REASON_TEXT[c.carryReason],
            carryReasonTurn: c.carryReasonTurn,
          }
        : {}),
      ...(c.dueTurn != null ? { dueTurn: c.dueTurn } : {}),
      ...(c.deliveryWindowTurns != null ? { deliveryWindowTurns: c.deliveryWindowTurns } : {}),
      ...(c.completedTurn != null ? { completedTurn: c.completedTurn } : {}),
      ...(c.lateFee != null ? { lateFee: c.lateFee, lateFeePaid: c.lateFeePaid } : {}),
      ...(deadlineForecast ? { deadlineForecast } : {}),
      assignedFactories: assigned,
      totalFactories: DEFENCE_FACTORY_SLOTS_PER_PLANT,
      plantLabel: (() => {
        const base = sector?.displayName?.trim() || sector?.stateId || "this plant";
        const host = sector?.countryId;
        return host && host !== c.countryId ? `${base} (${host})` : base;
      })(),
      ...(c.gradeCeiling != null ? { gradeCeiling: c.gradeCeiling } : {}),
      ...(c.selfDealing
        ? {
            selfDealing: {
              basis: c.selfDealing.basis,
              stakeShare: c.selfDealing.stakeShare,
              ministerName: c.selfDealing.ministerName,
            },
          }
        : {}),
      ...(c.termination
        ? {
            termination: {
              basis: c.termination.basis,
              fee: c.termination.fee,
              lotsCancelled: c.termination.lotsCancelled,
              ministerName: c.termination.ministerName,
            },
          }
        : {}),
    };
  });

  return {
    contracts: rows,
    board,
    boardPlants,
    standing,
    currentTurn,
    pendingCount: rows.filter((r) => r.status === "pending").length,
    gradeCeiling,
    totalEarned: rows.reduce((s, r) => s + r.earned, 0),
    totalNetMargin: rows.reduce((s, r) => s + r.amountPaid - r.productionCostPaid, 0),
    totalEncumbered: rows.reduce((s, r) => s + r.encumberedAmount, 0),
    liveBoardOrders,
    boardOrderCap: BOARD_MAX_LIVE_ORDERS_PER_CORPORATION,
  };
}
