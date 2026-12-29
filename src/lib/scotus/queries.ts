import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { SupremeCourtSeat, DocketCase } from "@/lib/db/types/scotus";
import { getGameStateCore } from "@/lib/gameState";
import { divergentDeathChance, type DivergentDeathChance } from "@/lib/scotus/tenure";
import { playerNominationDeadlineTurn } from "@/lib/scotus/rules/nppNomination";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
import { docketCasesCollection } from "@/lib/db/repositories/docketCases";

/**
 * Read layer for visibility. Exact UI is out of scope
 *, these are the data functions a future page/route would call for:
 *  - current Court composition (per-justice ideology, vacant seats)
 *  - full justice roster + ideology leans
 *  - history of past Docket cases and outcomes
 */

export interface ScotusSeatSummary {
  seatNumber: number;
  vacant: boolean;
  justiceName: string | null;
  justiceParty: string | null;
  justiceMode: SupremeCourtSeat["justiceMode"];
  economicLean: number | null;
  socialLean: number | null;
  isDivergent: boolean;
  /** True only for the preset's first occupant, never a later historical successor. */
  originalRoster: boolean;
  deathChance: DivergentDeathChance | null;
  /** Turn the seat was first seen vacant; null while occupied or not yet stamped. */
  vacantSinceTurn: number | null;
  /** Last turn a player President can nominate before the Administration files one. */
  nominationDeadlineTurn: number | null;
}

/** Current Court composition — one row per seat, vacant seats included so callers can see what's open before nominating. */
export async function getScotusComposition(
  db: Db,
  countryId: CountryId
): Promise<ScotusSeatSummary[]> {
  const [seats, gameState] = await Promise.all([
    supremeCourtSeatsCollection(db).find({ countryId }).sort({ seatNumber: 1 }).toArray(),
    getGameStateCore(db),
  ]);
  const currentTurn = gameState?.currentTurn;

  return seats.map((seat) => {
    const vacant =
      !seat.justiceCharacterId && !seat.justiceNppId && seat.justiceMode !== "historical";
    return {
      seatNumber: seat.seatNumber,
      vacant,
      justiceName: seat.justiceName,
      justiceParty: seat.justiceParty,
      justiceMode: seat.justiceMode,
      economicLean: seat.economicLean,
      socialLean: seat.socialLean,
      isDivergent: seat.isDivergent,
      originalRoster: seat.justiceMode === "historical" && seat.historicalOccupantIndex === 0,
      deathChance:
        !vacant && seat.isDivergent && currentTurn != null
          ? divergentDeathChance(currentTurn, seat.divergentHazardStartsTurn)
          : null,
      vacantSinceTurn: vacant ? (seat.vacantSinceTurn ?? null) : null,
      nominationDeadlineTurn: vacant ? playerNominationDeadlineTurn(seat.vacantSinceTurn) : null,
    };
  });
}

/** History of past Docket cases and their outcomes (affirmed/diverged), most recent first. */
export async function getScotusCaseHistory(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<DocketCase[]> {
  return docketCasesCollection(db)
    .find({
      countryId,
      status: "decided",
      ...(preset && { preset }),
    })
    .sort({ decidedAtTurn: -1 })
    .toArray();
}

/** Pending Docket cases the Court has yet to rule on, soonest decision year first. */
export async function getScotusUpcomingCases(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<
  Array<Pick<DocketCase, "caseKey" | "title" | "axis" | "decisionYear" | "hearingDueTurn">>
> {
  return docketCasesCollection(db)
    .find({ countryId, status: "pending", ...(preset && { preset }) })
    .project<Pick<DocketCase, "caseKey" | "title" | "axis" | "decisionYear" | "hearingDueTurn">>({
      _id: 0,
      caseKey: 1,
      title: 1,
      axis: 1,
      decisionYear: 1,
      hearingDueTurn: 1,
    })
    .sort({ decisionYear: 1, title: 1 })
    .limit(25)
    .toArray();
}
