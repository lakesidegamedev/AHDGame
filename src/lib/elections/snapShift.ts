import type { Election } from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import { pickNextCanonicalCycle, type PickedCanonicalCycle } from "@/lib/elections/canonicalCycle";
import type { CycleAnchorContext } from "@/lib/elections/cycleAnchorContext";
import { snapElectionResolutionYear } from "@/lib/turn/rules/snapElection";
import { electionToLarpYear } from "@/lib/utils/formatters";
import { getCycleAnchors } from "@/lib/elections/cycleAnchorContext";
import {
  UK_COMMONS_CYCLE_PERIOD_HOURS,
  UK_REGIONAL_COUNCIL_CYCLE_PERIOD_HOURS,
} from "@/lib/constants/turnTime";

/**
 * The end time a snap election lends to the NEXT regular race, or null when it
 * lends none.
 *
 * Shared by every spawn site so the rule lives in one place rather than four
 * copies that drift.
 *
 * Two cases return null:
 *   - A regular prior election: only a snap anchors the next cycle, so an
 *     admin-accelerated regular must not drag the calendar.
 *   - An imposed snap: a settlement's regime change dissolves the chamber and
 *     that is the whole of its business. The next regular lands on its
 *     canonical date, and the window guard in `pickNextCanonicalCycle` walks
 *     forward when that leaves no room for a primary.
 *
 * Takes the snap type from the caller rather than testing a `snap_` prefix:
 * each spawn site owns one chamber and must not inherit another chamber's
 * anchor.
 */
export function snapAnchorEndTime(
  prev: Pick<Election, "electionType" | "endTime" | "imposedSnap"> | null | undefined,
  snapType: string
): Date | null {
  if (!prev || prev.electionType !== snapType) return null;
  if (!prev.endTime) return null;
  if (prev.imposedSnap === true) return null;
  return prev.endTime;
}

/**
 * The LARP end turn the next regular race of `electionType` must anchor to, or
 * null when the next race belongs on the canonical calendar.
 *
 * A snap resets the parliamentary term clock, and the reset has to hold for
 * every later term, not just the first one. Two priors therefore carry an
 * anchor:
 *
 *   - a called snap (see {@link snapAnchorEndTime}): its end turn;
 *   - a regular race spawned on a snap-shifted schedule: the scheduled end turn
 *     stamped on it at spawn (`shiftedScheduleEndTurn`).
 *
 * The second case is what keeps a post-snap Parliament from falling back to
 * the canonical calendar one term later. Without it, a 1977 snap followed by a
 * 1982 regular jumped to the canonical 1990 cycle: an eight-year Parliament.
 * The stamp is the SCHEDULED turn, not the actual end time, so an
 * admin-accelerated regular still cannot drag the calendar.
 */
export function shiftedAnchorTurn(
  prev:
    | Pick<Election, "electionType" | "endTime" | "imposedSnap" | "shiftedScheduleEndTurn">
    | null
    | undefined,
  electionType: string,
  snapType: string,
  endTimeToTurn: (endTime: Date) => number
): number | null {
  if (!prev) return null;
  const snapEnd = snapAnchorEndTime(prev, snapType);
  if (snapEnd) return endTimeToTurn(snapEnd);
  if (prev.electionType === electionType && typeof prev.shiftedScheduleEndTurn === "number") {
    return prev.shiftedScheduleEndTurn;
  }
  return null;
}

export interface NextLowerChamberCycle {
  spawn: PickedCanonicalCycle;
  electionYear: number;
  /**
   * Present when the race sits on a snap-shifted schedule. Spawn sites stamp it
   * on the new election so its successor keeps the shifted term clock.
   */
  shiftedScheduleEndTurn?: number;
}

/**
 * Pick the next regular lower-chamber cycle, honouring a snap-shifted term
 * clock, and label it with the game year it actually resolves in.
 *
 * One function for every lower-chamber spawn site (UK Commons twice, JP
 * Shugiin, DE Bundestag, beta parliaments) so the rule cannot drift between
 * copies. When the shifted deadline no longer leaves room for a primary and a
 * general (a long pause, say), the race falls back to the canonical calendar
 * rather than never spawning.
 */
export function planNextLowerChamberCycle(params: {
  electionType: string;
  snapType: string;
  prev:
    | Pick<
        Election,
        | "electionType"
        | "endTime"
        | "endTurn"
        | "imposedSnap"
        | "cycle"
        | "shiftedScheduleEndTurn"
        | "preservedCommonsCloseTurn"
        | "imposedCommonsNoPriorSchedule"
      >
    | null
    | undefined;
  currentTurn: number;
  ctx: CycleAnchorContext;
  endTimeToTurn: (endTime: Date) => number;
  countryId?: CountryId;
}): NextLowerChamberCycle | null {
  const { electionType, snapType, prev, currentTurn, ctx, endTimeToTurn, countryId } = params;
  const base = {
    electionType,
    prevCycle: prev?.cycle ?? 0,
    currentTurn,
    ctx,
    ...(countryId ? { countryId } : {}),
  };
  if (electionType === "commons" && prev) {
    let anchor: number | null = null;
    if (prev.electionType === electionType) {
      anchor =
        prev.shiftedScheduleEndTurn ??
        prev.endTurn ??
        (prev.endTime ? endTimeToTurn(prev.endTime) : null);
      if (anchor == null && prev.cycle > 0) {
        anchor =
          getCycleAnchors(ctx).ukCommons +
          (prev.cycle - 1) * UK_REGIONAL_COUNCIL_CYCLE_PERIOD_HOURS;
      }
    } else if (prev.electionType === snapType) {
      anchor = prev.imposedSnap
        ? prev.preservedCommonsCloseTurn != null
          ? prev.preservedCommonsCloseTurn - UK_COMMONS_CYCLE_PERIOD_HOURS
          : !prev.imposedCommonsNoPriorSchedule
            ? getCycleAnchors(ctx).ukCommons +
              prev.cycle * UK_REGIONAL_COUNCIL_CYCLE_PERIOD_HOURS -
              UK_COMMONS_CYCLE_PERIOD_HOURS
            : null
        : (prev.endTurn ?? (prev.endTime ? endTimeToTurn(prev.endTime) : null));
    }
    if (anchor != null) {
      for (let skipped = 0; skipped < 20; skipped++) {
        const spawn = pickNextCanonicalCycle({
          ...base,
          prevCycle: base.prevCycle + skipped,
          priorEndTurn: anchor + skipped * UK_COMMONS_CYCLE_PERIOD_HOURS,
          maxSkip: 1,
        });
        if (spawn)
          return {
            spawn,
            electionYear: snapElectionResolutionYear(spawn.endTurn, ctx),
            shiftedScheduleEndTurn: spawn.endTurn,
          };
      }
      return null;
    }
  }
  const priorEndTurn = shiftedAnchorTurn(prev, electionType, snapType, endTimeToTurn);
  if (priorEndTurn != null) {
    const shifted = pickNextCanonicalCycle({ ...base, priorEndTurn });
    if (shifted) {
      return {
        spawn: shifted,
        electionYear: snapElectionResolutionYear(shifted.endTurn, ctx),
        shiftedScheduleEndTurn: shifted.endTurn,
      };
    }
  }
  const spawn = pickNextCanonicalCycle({ ...base, priorEndTurn: null });
  if (!spawn) return null;
  return {
    spawn,
    electionYear: electionToLarpYear(electionType, spawn.cycle, undefined, undefined, ctx),
  };
}
