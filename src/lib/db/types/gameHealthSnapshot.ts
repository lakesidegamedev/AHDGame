import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { TurnPhaseTelemetryMap } from "./turnPhaseTelemetry";

export interface TurnWarning {
  phase: string;
  message: string;
  turn: number;
  timestamp: Date;
}

export interface TurnError {
  phase: string;
  message: string;
  stack?: string;
  turn: number;
  timestamp: Date;
}

export interface IntegrityIssue {
  category: string;
  severity: "warning" | "error";
  message: string;
  documentId?: string;
  collection?: string;
}

export interface DataIntegrityResult {
  lastCheckTurn: number;
  checkCadenceTurns: number;
  orphanedCandidates: number;
  orphanedOfficials: number;
  partiesWithoutMembers: number;
  membersInDeletedParties: number;
  electionsWithoutCandidates: number;
  seatBackedSeatsWithoutOfficials: number;
  issues: IntegrityIssue[];
}

export type GameHealthSeverity = "ok" | "warning" | "error";

export type GameHealthQualification = "passing" | "non-passing" | "unverified";

export interface GameHealthSummary {
  severity: GameHealthSeverity;
  warningCount: number;
  errorCount: number;
  processingWarningCount: number;
  processingErrorCount: number;
  integrityWarningCount: number;
  integrityErrorCount: number;
  integrityChecked: boolean;
  qualification: GameHealthQualification;
}

export interface PopulationStats {
  activePlayers: number;
  totalCharacters: number;
  totalNPPs: number;
  emptySeats: number;
  totalSeats: number;
  partiesCount: number;
  activeElections: number;
  averagePartySize: number;
  byCountry: Partial<
    Record<
      CountryId,
      {
        players: number;
        npps: number;
        emptySeats: number;
        parties: number;
      }
    >
  >;
}

export interface EconomyStats {
  byCountry: Partial<
    Record<
      CountryId,
      {
        /**
         * Annualized real GDP GROWTH (%/yr), not a level; distinct from the `gdp` level field. A healthy convergence from 3.8%/yr toward ~2.3% potential reads as a collapse if mistaken for a level.
         */
        gdpGrowth: number;
        /** Real GDP LEVEL — sum of regional `states.gdp` for the country. */
        gdp: number;
        inflation: number;
        interestRate: number;
        bondDefaultRate: number;
        totalCorporationRevenue: number;
        averagePlayerFunds: number;
        fundCirculation: number;
      }
    >
  >;
}

export interface GameHealthSnapshot {
  _id: ObjectId;
  turn: number;
  year: number;
  timestamp: Date;
  health: GameHealthSummary;

  turnProcessing: {
    durationMs: number;
    success: boolean;
    phaseCount: number;
    phasesSkipped: number;
    warningCount: number;
    errorCount: number;
    warnings: TurnWarning[];
    errors: TurnError[];
    phaseStatuses: TurnPhaseTelemetryMap;
  };

  dataIntegrity: DataIntegrityResult | null;

  population: PopulationStats;

  economy: EconomyStats;
}
