import type { RefugeeReceptionOrder } from "@/lib/livingConflict/rules/refugeeReception";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { RegionCode } from "@/lib/military/types";
import type { WarGoal } from "@/lib/military/warGoals";
import type { WorldEntityId } from "@/lib/world/worldEntityManifest";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import type { OccupationScale } from "@/lib/military/rules/signedOccupation";
import type { ConflictOccupationState } from "@/lib/military/rules/occupationResistance";
import type { TheaterFront } from "@/lib/military/rules/theaterFronts";
import type { PendingDefensiveTactic } from "@/lib/military/rules/commanderTactics";

/**
 * A conflict: a dynamic battleground created at runtime. Units deploy to one
 * (`unit.theaterId` = a conflict id), generals command it, battles resolve at
 * it, supply/commitment track per it. The world starts with none.
 */

export type ConflictType =
  | "interstate"
  | "intervention"
  | "civil_war"
  | "independence"
  /** A proxy war fought on third-party soil; the sides are internal factions. */
  | "cold_war";
/**
 * `terms_pending` is a WON war that has not ended yet: the front has reached a pole,
 * every belligerent has stood down, and the victor holds a window in which to impose
 * one term. It is deliberately NOT "resolved", so every reader that treats a live war
 * as `status !== "resolved"` keeps counting it, and no second war can be declared
 * between the same pair while terms are outstanding.
 */
export type ConflictStatus =
  "active" | "escalating" | "winding_down" | "terms_pending" | "resolved";
export type SideKind = "state" | "coalition" | "generated";
export type ConflictBloc = "west" | "east" | "internal" | "contested";

export interface ConflictSide {
  /** Display label, e.g. "Insurgent Bloc" / "Government" / "United States". */
  label: string;
  /** Real belligerents whose units fight on this side; `[]` = a generated force. */
  countries: CountryId[];
  kind: SideKind;
  /** Cold War patron, if any. */
  backer?: "west" | "east";
  /**
   * Faction sides only: the world entity this faction represents.
   *
   * This is the DECLARABLE TARGET — `belligerentSideOf` and `sideOf` match it, so a
   * player declares on "North Vietnam" rather than needing a side-addressed mode. It
   * must never collide with a real CountryId: the admin creation route enforces that,
   * and the fog resolver's safety depends on it.
   */
  factionEntity?: WorldEntityId;
  /**
   * Faction sides only: the weight of the token force it brings. Small by design.
   * Decremented by its casualties and floored at zero; at zero the side is a walkover.
   */
  tokenStrength?: number;
}

/**
 * One country pulled into a war by a mutual-defence treaty, and who it came for.
 *
 * `defending` is the load-bearing field: it is what the separate-peace bar reads to
 * decide whether this country may still buy its way out, and what release reads to
 * decide who leaves when that country settles. Without it an auto-joined ally is
 * indistinguishable from one that declared war itself.
 */
export interface TreatyEntry {
  countryId: CountryId;
  /** The alliance that bound it, e.g. "NATO" / "WARSAW_PACT", or a custom org id. */
  organizationId: string;
  /**
   * Display name of the alliance at write time. Custom organization names live in
   * the database, so an id-only reader would have nothing to show. Absent on
   * older entries; readers fall back to built-in name, then id.
   */
  organizationName?: string;
  /**
   * Why the alliance was binding: a standing charter, or a posture its members voted
   * (Article 5). Absent on entries written before this field, all of which were
   * charter entries or bloc conflict-entry resolutions.
   */
  basis?: "charter" | "posture";
  /** The member this country was pulled in to defend. */
  defending: CountryId;
  joinedTurn: number;
}

export interface ConflictDoc {
  /** Dynamic conflict id (a unit's `theaterId` holds this, or "reserve"). */
  _id: string;
  /**
   * Sequential public number, 1-based per iteration — the conflict's address at
   * /world/conflicts/<conflictId>. Distinct from `_id`, which is the internal
   * theater key that units, declarations, reports and assignments all reference
   * and therefore cannot be renumbered.
   */
  conflictId: number;
  name: string;
  /**
   * Where it's fought — the map anchor. May not be a belligerent.
   *
   * WorldEntityId, not CountryId: a proxy war is hosted in a third-party state the game
   * does not implement as playable (NVN, SVN, KR). Same widening `OrgMemberId` already
   * made for org membership. `WorldEntityId` is `string`, so there is no compile-time
   * check left — validation lives at the admin creation route, the only writer.
   */
  hostCountry: WorldEntityId;
  /** Derived from the host country (map / regionThreat). The war's primary region. */
  region: RegionCode;
  /**
   * Additional regions this war has spread into, beyond `region`.
   *
   * A war does not stay in one country. As belligerents join, fronts extend into the
   * ground next door: a Central European war reaches the North Atlantic when the US
   * convoys start, and the Mediterranean when Italy joins.
   *
   * INVARIANT: every entry must be adjacent to `region` or to another entry, so the
   * theatre is always one connected piece of map. A war cannot be simultaneously in
   * Western Europe and the South Pacific with nothing in between; that is two wars.
   * Enforced by `canExtendConflictTo`.
   *
   * Optional, so every conflict created before this reads as a single-region war and
   * needs no migration.
   */
  extendedRegions?: RegionCode[];
  type: ConflictType;
  sideA: ConflictSide;
  sideB: ConflictSide;
  /** Cold War alignment of the conflict as a whole. */
  bloc: ConflictBloc;
  /**
   * Countries pulled in by a mutual-defence treaty. Optional, so every conflict
   * created before this feature reads as `undefined` and needs no migration.
   */
  treatyEntries?: TreatyEntry[];

  // Generated at birth (was hardcoded across BOTH old static datasets — the Theater
  // situation flavor AND the combat.ts Front battle-math data):
  terrain: string;
  /**
   * Whether this front reaches the sea. Absent means derive it from the host's
   * geography (`deriveSeaAccess`); set it only to override that, which is the case of a
   * war fought inland in a country that does have a coast.
   */
  seaAccess?: boolean;
  severity: "HIGH" | "MEDIUM" | "LOW";
  /** The generated side's weight (= old Theater.enemyBase). */
  baseStrength: number;
  /** Per-side supply, 0–100 (was Theater wSup/eSup). */
  supplyA: number;
  supplyB: number;
  /** Terrain combat factor — the defender/enemy strength multiplier (was Front.terr). */
  terr: number;
  /** Supply throughput baseline, 0–100 (was Front.infra). */
  infra: number;
  /** Enemy-unit composition for buildEnemy when a side is generated (was ENEMY_MIX). */
  enemyMix: string[];

  // Live state (seeded here; evolved by sub-project C):
  intensity: number;
  /**
   * First consecutive turn below the hot-war threshold used by Cold War
   * tension. Cleared while the war is hot, then restarted when it cools, so
   * hot turns never count toward public acclimation.
   */
  limitedWarSinceTurn?: number;
  /**
   * Share of the HOST country's territory held by side B: 0 = side A holds all of
   * it, 100 = side B holds all of it. Moved by battles; a stamped pole may end a
   * non-proxy war once its minimum lifetime elapses. See occupation.ts and
   * rules/warResolution.ts.
   */
  control: number;
  /** Coordinate mode: absent reads as legacy "host_0_100". */
  occupationScale?: OccupationScale;
  /** Signed front position in [-100, +100] when occupationScale is "signed_100". */
  signedControl?: number;
  /** Active resistance level, occupier posture, partisan funding, and civilian losses. */
  occupationState?: ConflictOccupationState;
  /** Optional 1-5 regional fronts whose weighted controls roll up to conflict control. */
  fronts?: TheaterFront[];
  /** Defensive tactics staged by side and front key ("_main" when no fronts). */
  pendingDefensiveTactics?: Partial<Record<"A" | "B", Record<string, PendingDefensiveTactic>>>;
  /** Temporary sector penalties from winning strategic bombing missions. */
  activeStrategicPenalties?: Array<{
    stateId: string;
    kind: "bomb_defense" | "bomb_energy";
    penaltyPct: number;
    expiresTurn: number;
  }>;
  /** `control` at creation — the front's starting line. Supply is derived from the
   *  displacement from here, so it must not be recomputed from the (growing) rosters. */
  controlStart?: number;
  /** Seeded supply values, preserved so live supply can be derived, not accumulated. */
  supplyBaseA?: number;
  supplyBaseB?: number;
  /**
   * Trailing `control` reading, for the war-effort momentum term.
   *
   * Refreshed by `applyOccupation` once it is older than the momentum window.
   * Absent means "no history yet", which scores momentum at zero rather than
   * undefined — the provider derives a default and never requires this field.
   */
  controlSample?: { turn: number; control: number };
  /**
   * When each belligerent entered, and where the front stood at the time.
   *
   * Written by `joinSide`, so BOTH the treaty path and the declare-into-an-
   * existing-war path record one; `treatyEntries` covers only the former and is
   * not a complete entry ledger. Founding belligerents are absent and fall back
   * to `startTurn` / `controlStart`.
   *
   * `control` is what keeps a late joiner from inheriting the war record its
   * side built before it arrived: war effort is scored from the front as it
   * stood when THIS country entered, not from the conflict's opening line.
   */
  joinTurns?: Array<{ countryId: CountryId; turn: number; control: number }>;
  status: ConflictStatus;
  /**
   * Every third-party country in the theatre — the roster that changes bloc when the
   * war resolves. `hostCountry` stays the single map anchor. Read through
   * `hostEntitiesOf`, never directly: absent must mean "just the anchor".
   */
  hostEntities?: WorldEntityId[];
  /**
   * Which side most recently MOVED into control of 100% of the host territory.
   *
   * Creation never stamps a side merely because it starts at its own pole. Nullable,
   * not merely optional: a front pushed back off the pole is explicitly CLEARED to
   * null, and "the hold was broken" is state worth storing rather than inferring.
   */
  poleSide?: "A" | "B" | null;
  /** Turn battle movement reached the pole. Cleared if the front comes off it. */
  poleSinceTurn?: number | null;
  /** What this war was declared for. Absent on conflicts predating declarations. */
  warGoal?: WarGoal;
  /** The bill that declared it, for the record page. */
  declaredByBillId?: string;
  /**
   * Set when the front reaches a pole and the victor may impose one term.
   *
   * Cleared implicitly by the war resolving: a resolved conflict's window is spent
   * whether it was used or it lapsed.
   */
  termsWindow?: {
    victor: "A" | "B";
    /** Founding belligerent of the winning side. The ONLY country that may impose. */
    imposer: CountryId;
    /** Founding belligerent of the losing side. The country the term lands on. */
    target: CountryId;
    /** Lapses ON this turn, the same boundary convention as an offer and a truce. */
    closesTurn: number;
  };
  /**
   * The term a settlement took, once one is reached. Read by the news wire, which
   * builds its copy from this rather than parsing the outcome prose.
   *
   * Absent on a war that ended with no terms, which includes every war resolved
   * before this feature and every lapsed window.
   */
  settlement?: {
    term: PeaceTerm;
    /** "dictated" via a war won outright, "negotiated" via an accepted offer. */
    path: "dictated" | "negotiated";
    imposedBy: CountryId;
    target: CountryId;
    turn: number;
  };
  /**
   * Wire dispatches already filed for this conflict, so each posts exactly once.
   *
   * The STAMP, not the state, is what makes a one-off post one-off: a settled war
   * stays settled for ever, and a sweeper keyed on the state alone would repost it
   * every tick.
   */
  postedWireEvents?: string[];
  /** Refuge offered by countries outside the war, carried out by the demographics phase. */
  refugeOrders?: RefugeeReceptionOrder[];
  /** True while any refuge order is still to be carried out. */
  refugeOrdersPending?: boolean;
  createdBy: "player" | "event" | "seed";
  startTurn: number;
  endTurn?: number;
  outcome?: { winner: "A" | "B" | "stalemate"; note: string };
}
