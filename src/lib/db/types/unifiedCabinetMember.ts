import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { IterationStampFields } from "./gameState";

/**
 * Unified cabinet member document — works for all countries.
 * Collection: "cabinetMembers"
 * One document per active cabinet appointment.
 */
export interface UnifiedCabinetMember extends IterationStampFields {
  directiveRevision?: number;
  _id: ObjectId;
  countryId: CountryId;
  positionId: string;
  /**
   * Character holder. `null` when the seat is held by an NPP (see `isNPP` /
   * `nppId`) — e.g. a fully-autonomous NPP government's directly-filled cabinet.
   * Mirrors the `ElectedOfficial` nullable-character + NPP-id pattern.
   */
  characterId: ObjectId | null;
  characterName: string;
  party?: string;
  /** True when this seat is held by an NPP rather than a character. */
  isNPP?: boolean;
  /** The seated NPP's id when `isNPP` is true. */
  nppId?: ObjectId;

  /**
   * Who appointed this member (head-of-gov character id). `null` when the
   * appointing head of government is itself an NPP (see `appointedByNppId`).
   */
  appointedByCharacterId: ObjectId | null;
  /** The appointing head-of-gov's NPP id, when appointed by an NPP government. */
  appointedByNppId?: ObjectId;
  appointedAt: Date;
  /**
   * Game-clock turn the appointment was seated. Stamped by the
   * autonomous fill path (`formNppCabinet`); absent on legacy docs and on
   * player/caretaker appointments, which never consult it. Drives the
   * reshuffle-guard minimum tenure so a new minister is not judged before its
   * orders can act. Survives restarts (persisted); a vacated seat is deleted,
   * so the refill naturally restarts tenure.
   */
  appointedTurn?: number;
  /** When the appointment was confirmed (US: senate vote; UK: immediate) */
  confirmedAt?: Date;
  /**
   * True when the executive seated this holder directly, without the legislative
   * confirmation the country's government type otherwise requires. Absent means
   * confirmed: the confirmation path inserts a fresh document rather than
   * clearing the flag, and every member predating acting appointments lacks it.
   *
   * Costs national approval each turn (`governmentApproval`). Departmental
   * authority matches confirmed holders; actingExpiresOnTurn still limits tenure.
   */
  acting?: boolean;

  /** Ministerial action pool (0 to MINISTERIAL_ACTION_CAP, +1 every MINISTERIAL_ACTION_ACCRUAL_TURNS turns) */
  ministerialActions: number;
  /** YYYY-MM-DD (`America/New_York`) the pool was seeded or backfilled */
  lastMinisterialActionResetDay?: string;
  ministerialActionMirrorVersion?: number;
  /** Turn the pool last gained its per-turn accrual (idempotency stamp). */
  lastMinisterialActionAccrualTurn?: number;
  /** Turn the holder last bought +1 action with main AP (once per turn). */
  lastMinisterialActionTopUpTurn?: number;
  /**
   * Role slot for UK dual-ministry rules: one "departmental"
   * plus one "central" row per player. Absent on legacy rows and outside the
   * UK, where a missing slot keeps the one-seat-per-character semantics.
   */
  roleSlot?: "departmental" | "central";
  /** @deprecated Legacy turn-based regen marker — no longer consulted */
  lastActionGrantedTurn?: number;
  /** Custom banner image for office page */
  bannerImageUrl?: string;

  /** Turn the acting appointment was seated. Absent on confirmed holders. */
  actingSinceTurn?: number;
  /** Turn the acting appointment lapses: `actingSinceTurn + ACTING_TENURE_TURNS`. */
  actingExpiresOnTurn?: number;

  createdAt: Date;
  updatedAt: Date;
}
