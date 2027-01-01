import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { UnitDomain } from "@/lib/db/types/militaryUnit";

/**
 * `pending` is where every player-supplied contract starts: a minister awards it, and it does
 * nothing until the supplying CEO accepts. Suppliers without a player CEO start `active`.
 * Only `active` delivers or draws on the appropriation.
 * `declined` is the CEO's refusal, kept distinct from the minister's `cancelled` so the
 * order book records who walked away.
 */
export type DefenceContractStatus = "pending" | "active" | "complete" | "cancelled" | "declined";

/**
 * A standing order between a country's defence seat and one of its OWN defence sectors.
 *
 * Domestic only, and that is a hard constraint rather than a simplification: the defence
 * appropriation is denominated in the country's local currency while a corporation carries
 * its own `liquidCurrencyCode` — which is *absent* on pre-forex corps and documented as
 * "treat as USD". Paying across a currency boundary would silently mis-denominate, and there
 * is no exchange-rate document at all for the six Eastern Bloc countries. Sharing a country
 * makes buyer and supplier share a currency by construction. Arms exports need their own
 * design, starting with that question.
 */
export interface DefenceContract {
  _id: ObjectId;
  /** Public tender whose winning bid created this contract; absent on existing contracts. */
  tenderId?: string;
  /**
   * The requirements-board posting this order was signed from, and the platform it named.
   *
   * Absent on tenders and on legacy awards. Present orders carry a delivery deadline and a
   * late fee, which is the whole difference between a posted requirement and a negotiated
   * contract: the board is buying against a shortage, so it needs the materiel by a date.
   */
  boardOfferId?: string;
  programmeName?: string;
  /** Turn this order must be fully delivered by. Absent means no deadline applies. */
  dueTurn?: number;
  /** Turns from signing to `dueTurn`, as posted, so the deadline is legible afterwards. */
  deliveryWindowTurns?: number;
  /** Turn the last outstanding lot was delivered, stamped once on completion. */
  completedTurn?: number;
  /**
   * Late fee this order has accrued (at completion or while stalled past the deadline after a
   * product switch), and whether the full accrued fee has been collected.
   */
  lateFee?: number;
  lateFeePaid?: boolean;
  /** Local-currency late fee actually collected so far across incremental and final settlements. */
  lateFeePaidAmount?: number;
  /** Set once the fee is finally settled (closed order or fee cap reached). */
  lateFeeSettled?: boolean;
  /** The buying country. Equals the supplying corporation's `countryId` — see above. */
  countryId: CountryId;
  corporationId: ObjectId;
  /** The specific plant. Strategy — and therefore component — is per sector, not per corp. */
  sectorId: ObjectId;
  /**
   * Resolved from the sector's strategy when the contract is awarded, and FROZEN there. A CEO
   * who re-tools mid-contract does not silently start delivering tanks against an order for
   * submarines; the contract is for a component, and re-tooling makes it undeliverable rather
   * than differently-deliverable.
   */
  component: UnitDomain;
  lotsOrdered: number;
  lotsDelivered: number;
  /**
   * Fractional materiel produced but not yet turned into a whole delivered lot, carried turn to
   * turn. Always in [0, 1). Without it a plant producing under one lot per turn delivers nothing
   * forever, because each turn's sub-lot output was floored to zero and discarded.
   */
  deliveryCarry?: number;
  /** Struck at award, in the country's local currency. Does not drift with GDP afterwards. */
  pricePerLot: number;
  /** Quarter-window allocation reserved when this contract was awarded. */
  allocationWindowId?: string;
  /** Lots charged to that allocation. Used to release undelivered quota on cancellation. */
  allocatedLots?: number;
  /** Delivered lots whose payment was administratively recovered after an invalid over-award. */
  administrativeClawbackLots?: number;
  /** Local-currency amount recovered for administrativeClawbackLots. */
  administrativeClawbackAmount?: number;
  /** Invalid payment no longer held by the supplier and therefore not collectible there. */
  administrativeClawbackUnrecoveredAmount?: number;
  administrativeClawbackAt?: Date;
  administrativeClawbackRunId?: string;
  /**
   * Local currency still COMMITTED against the defence appropriation for undelivered lots.
   *
   * Set to the contract's full cost at award and drawn down lot by lot on delivery, so the
   * appropriation always knows what it owes before it is asked to pay. Released in full when
   * the contract is cancelled or declined, and any rounding residue is released on completion.
   * Absent on contracts awarded before encumbrance shipped; those are treated as 0, which is
   * the only safe reading - the money was never reserved for them.
   */
  encumberedAmount?: number;
  /** Local currency actually paid to the supplier so far, across every delivery. */
  amountPaid?: number;
  /**
   * Bond (deposit) the supplier posted at signing, 10-20% of estimated build cost. Deducted
   * from the corporation's liquidCapital at signing and refunded (proportionally) as lots
   * are delivered. Forfeited on cancellation or termination.
   */
  bondAmount?: number;
  /** How much of the bond has been refunded so far, across deliveries. */
  bondRefunded?: number;
  /** Production cost the supplier has borne so far, so margin is legible on the order book. */
  productionCostPaid?: number;
  /**
   * The grade ceiling the MINISTER set on this order (0..3), bounding what they are willing to
   * pay for as well as what they receive. The delivered grade is the tightest of this, the
   * supplier's research ceiling, and the era cap. Absent means "whatever the supplier can
   * build", which is how every contract behaved before ministers could specify.
   */
  gradeCeiling?: number;
  /**
   * Production lines the CONTRACTOR has assigned to this order, out of
   * `DEFENCE_FACTORY_SLOTS_PER_PLANT`. Throughput scales with it, price per lot does not.
   * Absent on legacy contracts, where the default allocation reproduces the old even split.
   */
  assignedFactories?: number;
  /** Plant-issued sequence fences delayed CEO allocation writes. */
  factoryAllocationSequence?: number;
  /**
   * Why this contract shipped less than it could have on its last delivery turn,
   * or absent when it shipped everything it built.
   *
   * Every sweep boundary (sub-lot output, unaffordable appropriation, order down
   * to its last part-lot) carries the work in `deliveryCarry` and records why
   * here, so nothing is discarded silently.
   */
  carryReason?: DefenceCarryReason;
  /** Turn `carryReason` was last written, so a stale reason is legible as stale. */
  carryReasonTurn?: number;
  /**
   * Public disclosure that the awarding minister had an interest in the supplier. Set once, at
   * award, and never cleared: the record of who signed what does not improve with age.
   */
  selfDealing?: {
    basis: "owner" | "shareholding";
    /** Fraction of the supplier (0..1) the minister held at award. */
    stakeShare: number;
    ministerCharacterId?: ObjectId;
    ministerName?: string;
    /** Favorability the minister paid for it, for the order book to state plainly. */
    favorabilityPenalty: number;
  };
  /**
   * Consecutive delivery turns this contract missed for a reason of the SUPPLIER's making.
   *
   * Counted by the delivery sweep, never asserted by the minister, because it is the thing
   * that decides whether tearing the contract up is free. Reset to zero on any turn that
   * ships, banks normal sub-lot progress, or fails for a reason on the buyer's side. Absent
   * means zero, which is the right reading for every contract awarded before the streak
   * existed: a clean record, not an unprovable one.
   */
  supplierFaultTurns?: number;
  /** Last turn the fault streak was incremented, so a re-run cannot count the same turn twice. */
  supplierFaultThroughTurn?: number;
  /**
   * How this contract ended when a minister ended it, and what that cost.
   *
   * Set once, on cancellation, and never cleared. A withdrawn offer and a contract torn up
   * mid-build are both `status: "cancelled"` on the order book, and the difference between
   * them is the whole point: one owed nothing, the other owed the supplier its margin and put
   * the minister's name on the public wire.
   */
  termination?: {
    basis: "withdrawal" | "cause" | "convenience";
    /** Break fee owed to the supplier, in local currency. Zero unless convenience. */
    fee: number;
    /**
     * Whether the fee's cash leg actually landed. Absent on a termination that owed nothing.
     *
     * False means the order is closed and the supplier has NOT been compensated, which is a
     * repair queue item rather than a settled record. The money-move key is derived from the
     * contract id, so replaying it cannot pay twice.
     */
    feePaid?: boolean;
    /** Undelivered lots at the moment it was torn up. */
    lotsCancelled: number;
    ministerCharacterId?: ObjectId;
    ministerName?: string;
    /** Favorability the minister paid for it, for the order book to state plainly. */
    favorabilityPenalty: number;
    /** A competing domestic supplier the minister holds a stake in, when there was one. */
    competingSupplierName?: string;
    turn: number;
  };
  /**
   * Which economics settle this contract's deliveries.
   *
   * `"margin"` means build cost is a share of `pricePerLot` at `TARGET_SUPPLIER_MARGIN`,
   * so a delivery converts appropriation into materiel and pays the supplier a normal
   * return.
   *
   * **ABSENT means the contract predates that change and settles under the old
   * economics**, where cost was a raw commodity bill and the supplier kept nearly the
   * whole contract. A player who signed under the old terms keeps them for remaining
   * lots.
   *
   * Absence is the marker so no backfill is needed: every pre-existing contract is
   * grandfathered by construction.
   */
  costBasis?: "margin";
  status: DefenceContractStatus;
  awardedTurn: number;
  updatedAt?: Date;
}

/**
 * Why a delivery turn banked output instead of shipping it. Ordered from the supplier's
 * problem to the buyer's, which is also the order the sweep discovers them in.
 */
export type DefenceCarryReason =
  | "sub_lot_output"
  | "appropriation_short"
  | "order_remainder"
  | "supplier_ineligible"
  | "retooled_off_component"
  | "no_output"
  | "supplier_cannot_fund_loss"
  | "turn_spend_cap"
  | "minimum_term"
  | "already_settled_this_turn";

/** One line of plain text per reason, shared by the ministerial and corporate order books. */
export const DEFENCE_CARRY_REASON_TEXT: Record<DefenceCarryReason, string> = {
  sub_lot_output:
    "The plant built part of a lot this turn. It is banked and ships as soon as it reaches a " +
    "whole lot.",
  appropriation_short:
    "Lots are built and waiting. The defence appropriation could not cover them this turn, so " +
    "they ship when it can.",
  order_remainder:
    "More was built than the order still needs. The surplus is held against the remaining lots " +
    "rather than delivered.",
  supplier_ineligible:
    "The supplier cannot currently be paid from this appropriation, so nothing shipped.",
  retooled_off_component:
    "This plant switched to a different product line and no longer builds the contracted item, " +
    "so nothing shipped. Past the deadline, late fees accrue each turn up to the contract cap.",
  no_output: "The plant produced nothing this turn, so nothing shipped.",
  supplier_cannot_fund_loss:
    "Input prices have risen above the price this order was struck at. The company cant afford " +
    "these losses with the current cash stockpile so you will take a bond to keep the company " +
    "above its minimum limit to keep all sectors running. The company's cash is now below zero.",
  turn_spend_cap:
    "Lots are built and waiting. The appropriation is limited in how much it can pay out in a " +
    "single turn, so they ship over the next few turns rather than all at once.",
  minimum_term:
    "This board order is spread over at least ten turns. Lots built beyond this turn's share " +
    "are banked and ship over the following turns.",
  already_settled_this_turn: "This contract has already been settled for this turn.",
};
