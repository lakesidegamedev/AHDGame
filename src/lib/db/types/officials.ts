import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";

export type SenateClass = 1 | 2 | 3;

export interface ElectedOfficial {
  directiveRevision?: number;
  _id: ObjectId;
  impeachmentFilingRevision?: number;
  billConfidenceRevision?: number;
  /** Serializes member-filed PM nominations with seat changes. */
  pmNominationFence?: number;
  countryId?: CountryId;
  officeType:
    | "senate"
    | "house"
    | "stateSenate"
    | "governor"
    | "president"
    | "vicePresident"
    | "commons"
    | "regionalCouncil"
    | "primeMinister"
    | (string & {});
  state?: string;
  senateClass?: SenateClass;
  /** Governor-row fence for concurrent Senate vacancy appointments. */
  senateAppointmentRevision?: number;
  /** Transaction fence for concurrent Senate expulsion filings. */
  senateExpulsionRevision?: number;
  /** President-row fence for acting appointments and changes of administration. */
  actingAppointmentRevision?: number;
  /** Staggered multi-seat chamber class (e.g. JP Sangiin 1/2). Distinct from senateClass,
   * which is single-seat US Senate. Needed to scope deletion/sweep when one class
   * resolves so the other class's officials aren't wiped. */
  chamberClass?: 1 | 2;
  district?: number;
  constituency?: string;
  constituencyId?: string;
  seatsHeld?: number;
  characterId: ObjectId | null;
  characterName?: string;
  party?: string;
  isNPP?: boolean;
  nppId?: ObjectId | null;
  electedAt?: Date;
  /** General election that seated this row; lets a rerun of that election recognise its own seating. */
  electionId?: ObjectId;
  /** A party won this mandate and declined to seat the candidate for the term. */
  legislativeAbstention?: { partyId: string; candidateId: string; seats: number };
  termEnds?: Date;
  /** True if appointed (Senate only), false if elected */
  isAppointment?: boolean;
  /** An acting executive serves until the ordinary selection process seats a successor. */
  isActing?: boolean;
  /** US gubernatorial appointment for this term, carried through a vacancy. */
  lieutenantGovernor?: {
    holderId: ObjectId;
    kind: "character" | "npp";
    name: string;
    appointedAt: Date;
  };
  /** The elected governor’s party for the existing uncontested special-election fallback. */
  actingGovernorPriorParty?: string;
  /** Character ID of appointing governor (if isAppointment is true) */
  appointedBy?: ObjectId;
  /**
   * How this seat was won.
   * "direct" — Constituency/single-member seat (Wahlkreis for DE, all seats for FPTP countries)
   * "list"   — List seat won via Zweitstimme / Landesliste (DE AMS only today)
   * Absent/undefined for legacy records; treat as "direct".
   */
  seatSource?: "direct" | "list";
  /** Individual Hungarian mandate; NPC members retain their shared financial owner. */
  hungarianAssemblyMandate?: {
    receiptId: string;
    personId: string;
    tier: "constituency" | "territorial" | "national";
    districtId: string;
    rootCandidateId: string;
  };

  bulgarianFoundingMandate?: {
    receiptId: string;
    personId: string;
    tier: "constituency" | "list";
    districtId: string;
    rootCandidateId: string;
  };
  /**
   * Vice-president self-serve action pool. Present only
   * on the `vicePresident` office doc. Gains +1 every `VP_ACTION_ACCRUAL_TURNS`
   * turns up to `VP_ACTION_CAP` (see vicePresidentActionReset.ts) and is
   * spent one-per-action by the VP action endpoint. Absent on non-VP offices
   * and on legacy VP docs (backfilled lazily on first action).
   */
  vpActionsRemaining?: number;
  /** Eastern-time calendar day (`YYYY-MM-DD`) the VP action pool was seeded. */
  lastVpActionResetDay?: string;
  /** Turn the VP pool last gained its per-turn accrual (idempotency stamp). */
  lastVpActionAccrualTurn?: number;
  /** Turn the VP last bought +1 action with main AP (once per turn). */
  lastVpActionTopUpTurn?: number;
  /**
   * Westminster whip withdrawal: true while the MP sits suspended from the
   * parliamentary party as an independent with elevated reselection risk.
   * Set only by the sitting PM; absent means whipped.
   */
  whipWithdrawn?: boolean;
  /** When the whip was withdrawn. */
  whipWithdrawnAt?: Date;
  /** PM character that withdrew the whip. */
  whipWithdrawnByCharacterId?: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
