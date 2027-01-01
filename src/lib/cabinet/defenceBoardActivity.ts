import type { ObjectId, Db } from "mongodb";
import type { UnitDomain } from "@/lib/db/types/militaryUnit";
import { BOARD_BASIS_TEXT } from "@/lib/db/types/defenceBoardOffer";
import { listClosedBoardOffers } from "@/lib/db/collections/defenceBoardOffers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { defenceContractsCollection } from "@/lib/db/repositories/defenceContracts";

/**
 * How a posting that left the board ended, from the ministry's side.
 *
 * `expired` is the one outcome nobody acted on: the ministry withdrew work the board had
 * offered, which is the signal that the requirement was unattractive rather than unmet.
 */
export type BoardActivityOutcome =
  "building" | "overdue" | "delivered" | "delivered-late" | "cancelled" | "declined" | "expired";

/** One posting that recently left the board, and what became of it. */
export interface DefenceBoardActivityView {
  _id: string;
  name: string;
  note: string;
  component: UnitDomain;
  grade: number;
  lots: number;
  value: number;
  basisText: string;
  /** Rush orders pay more and were due sooner. */
  urgency?: string;
  postedTurn: number;
  /** Corporation that signed it. Absent when no one did. */
  corporationName?: string;
  signedTurn?: number;
  outcome: BoardActivityOutcome;
  /** Deadline on the order it became, once someone signed. */
  dueTurn?: number;
  completedTurn?: number;
  /** Whole turns past the deadline: still running when overdue, final when delivered. */
  lateTurns?: number;
  /** Fee the ministry charged on a late completion. */
  lateFee?: number;
}

/** Postings shown in the history. Enough to judge a trend, short enough to scan. */
export const BOARD_ACTIVITY_LIMIT = 8;

/**
 * What happened to the last postings on this country's board.
 *
 * Read from the closed offers themselves, then joined to the corporation that signed and
 * the order it became. The panel exists to answer one question the open board cannot:
 * whether posting requirements actually turns into materiel, or just into withdrawals.
 */
export async function loadRecentBoardActivity(
  db: Db,
  countryId: string,
  currentTurn: number,
  limit = BOARD_ACTIVITY_LIMIT
): Promise<DefenceBoardActivityView[]> {
  const offers = await listClosedBoardOffers(db, countryId, limit);
  if (offers.length === 0) return [];

  const corporationIds = [
    ...new Map(
      offers.flatMap((offer) => (offer.takenBy ? [[offer.takenBy.toString(), offer.takenBy]] : []))
    ).values(),
  ];
  const contractIds = [
    ...new Map(
      offers.flatMap((offer) =>
        offer.contractId ? [[offer.contractId.toString(), offer.contractId]] : []
      )
    ).values(),
  ];

  const [corporations, contracts] = await Promise.all([
    corporationIds.length > 0
      ? corporationsCollection<{ _id: ObjectId; name?: string }>(db)
          .find({ _id: { $in: corporationIds } }, { projection: { name: 1 } })
          .toArray()
      : Promise.resolve([]),
    contractIds.length > 0
      ? defenceContractsCollection(db)
          .find(
            { _id: { $in: contractIds } },
            { projection: { status: 1, dueTurn: 1, completedTurn: 1, lateFee: 1 } }
          )
          .toArray()
      : Promise.resolve([]),
  ]);
  const corporationById = new Map(corporations.map((corp) => [corp._id.toString(), corp]));
  const contractById = new Map(contracts.map((contract) => [contract._id.toString(), contract]));

  return offers.map((offer) => {
    const contract = offer.contractId ? contractById.get(offer.contractId.toString()) : undefined;
    const corporation = offer.takenBy ? corporationById.get(offer.takenBy.toString()) : undefined;
    const base = {
      _id: offer._id.toString(),
      name: offer.name,
      note: offer.note,
      component: offer.component,
      grade: offer.grade,
      lots: offer.lots,
      value: offer.lots * offer.pricePerLot,
      basisText: BOARD_BASIS_TEXT[offer.basis],
      urgency: offer.urgency ?? "standard",
      postedTurn: offer.postedTurn,
      ...(corporation?.name ? { corporationName: corporation.name } : {}),
      ...(offer.takenTurn != null ? { signedTurn: offer.takenTurn } : {}),
    };

    if (offer.status === "expired") return { ...base, outcome: "expired" as const };
    if (!contract) return { ...base, outcome: "building" as const };

    if (contract.status === "complete") {
      const completedTurn = contract.completedTurn ?? contract.dueTurn ?? currentTurn;
      const lateTurns =
        contract.dueTurn != null ? Math.max(0, completedTurn - contract.dueTurn) : 0;
      return {
        ...base,
        outcome: lateTurns > 0 ? ("delivered-late" as const) : ("delivered" as const),
        ...(contract.dueTurn != null ? { dueTurn: contract.dueTurn } : {}),
        completedTurn,
        lateTurns,
        ...(contract.lateFee != null ? { lateFee: contract.lateFee } : {}),
      };
    }
    if (contract.status === "cancelled" || contract.status === "declined") {
      return {
        ...base,
        outcome: contract.status,
        ...(contract.lateFee != null && contract.lateFee > 0 ? { lateFee: contract.lateFee } : {}),
      };
    }

    if (contract.dueTurn != null && currentTurn > contract.dueTurn) {
      return {
        ...base,
        outcome: "overdue" as const,
        dueTurn: contract.dueTurn,
        lateTurns: currentTurn - contract.dueTurn,
        ...(contract.lateFee != null && contract.lateFee > 0 ? { lateFee: contract.lateFee } : {}),
      };
    }
    return {
      ...base,
      outcome: "building" as const,
      ...(contract.dueTurn != null ? { dueTurn: contract.dueTurn } : {}),
    };
  });
}
