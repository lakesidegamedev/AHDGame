import type {
  TimelineCategory,
  TimelineCounts,
  TimelineItem,
  TimelineRole,
  TimelineStatus,
  TimelineTimingKind,
} from "../types";

const HOUR_MS = 3_600_000;

export function buildTimelineMilestoneLabel(
  timingKind: TimelineTimingKind,
  turn: number | null,
  fallback = "Scheduled close"
): string {
  switch (timingKind) {
    case "due_turn":
      return turn != null ? `Due on turn ${turn}` : fallback;
    case "estimated_finish":
      return turn != null ? `Estimated finish on turn ${turn}` : fallback;
    case "earliest_finish":
      return turn != null ? `Earliest finish on turn ${turn}` : fallback;
    case "waiting_market":
      return "Waiting for market placement";
    case "completed_turn":
      return turn != null ? `Completed on turn ${turn}` : "Completed recently";
    case "closing_at":
    default:
      return fallback;
  }
}

export function hoursUntilTimelineMilestone(
  item: Pick<TimelineItem, "dueTurn" | "dueAt" | "status">,
  currentTurn: number,
  nowMs: number
): number {
  if (item.dueTurn !== null) return item.dueTurn - currentTurn;
  if (item.dueAt !== null) {
    const parsed = Date.parse(item.dueAt);
    if (!Number.isNaN(parsed)) return (parsed - nowMs) / HOUR_MS;
  }
  return item.status === "completed" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
}

export function compareTimelineItems(
  a: TimelineItem,
  b: TimelineItem,
  currentTurn: number,
  nowMs: number
): number {
  const aCompleted = a.status === "completed" ? 1 : 0;
  const bCompleted = b.status === "completed" ? 1 : 0;
  if (aCompleted !== bCompleted) return aCompleted - bCompleted;

  if (aCompleted === 1) {
    const aTurn = a.completedTurn ?? a.dueTurn ?? 0;
    const bTurn = b.completedTurn ?? b.dueTurn ?? 0;
    if (aTurn !== bTurn) return bTurn - aTurn;
    return a.title.localeCompare(b.title);
  }

  const aHours = hoursUntilTimelineMilestone(a, currentTurn, nowMs);
  const bHours = hoursUntilTimelineMilestone(b, currentTurn, nowMs);

  const aAction = a.actionRequired ? 0 : 1;
  const bAction = b.actionRequired ? 0 : 1;
  if (aAction !== bAction) {
    // Undated waiting items always sit below dated/actionable items.
    if (Number.isFinite(aHours) && Number.isFinite(bHours)) {
      if (Math.abs(aHours - bHours) > 6) return aHours - bHours;
      return aAction - bAction;
    }
    return aAction - bAction;
  }

  if (aHours !== bHours) return aHours - bHours;

  const aStalled = a.status === "stalled" ? 0 : 1;
  const bStalled = b.status === "stalled" ? 0 : 1;
  if (aStalled !== bStalled) return aStalled - bStalled;

  return a.title.localeCompare(b.title);
}

export interface TimelineFilterOptions {
  role?: TimelineRole | "all";
  category?: TimelineCategory | "all";
  corporationId?: string | "all";
  status?: TimelineStatus | "all";
}

export function filterTimelineItems(
  items: readonly TimelineItem[],
  filters: TimelineFilterOptions
): TimelineItem[] {
  return items.filter((item) => {
    if (filters.role && filters.role !== "all" && item.role !== filters.role) return false;
    if (filters.category && filters.category !== "all" && item.category !== filters.category) {
      return false;
    }
    if (
      filters.corporationId &&
      filters.corporationId !== "all" &&
      item.corporationId !== filters.corporationId
    ) {
      return false;
    }
    if (filters.status && filters.status !== "all" && item.status !== filters.status) return false;
    return true;
  });
}

export function summarizeTimelineCounts(items: readonly TimelineItem[]): TimelineCounts {
  let actionRequired = 0;
  let inProgress = 0;
  let waiting = 0;
  let stalled = 0;
  let completed = 0;

  for (const item of items) {
    if (item.actionRequired || item.status === "action_required") actionRequired += 1;
    if (item.status === "in_progress") inProgress += 1;
    else if (item.status === "waiting") waiting += 1;
    else if (item.status === "stalled") stalled += 1;
    else if (item.status === "completed") completed += 1;
  }

  return {
    total: items.length,
    actionRequired,
    inProgress,
    waiting,
    stalled,
    completed,
  };
}

export function computeShareIssuanceEstimate(input: {
  requestedShares: number;
  remainingShares: number;
  currentTurn: number;
  estimatedSharesPerTurn?: number;
}): {
  placedShares: number;
  remainingShares: number;
  estimatedInitialPlacement: number;
  earliestFinishTurn: number | null;
  timingKind: TimelineTimingKind;
  milestoneLabel: string;
} {
  const requested = Math.max(0, Math.floor(input.requestedShares));
  const remaining = Math.max(0, Math.min(requested, Math.floor(input.remainingShares)));
  const placedShares = Math.max(0, requested - remaining);
  const perTurn =
    input.estimatedSharesPerTurn &&
    Number.isFinite(input.estimatedSharesPerTurn) &&
    input.estimatedSharesPerTurn > 0
      ? Math.floor(input.estimatedSharesPerTurn)
      : 0;

  if (remaining === 0) {
    return {
      placedShares,
      remainingShares: 0,
      estimatedInitialPlacement: requested,
      earliestFinishTurn: input.currentTurn,
      timingKind: "completed_turn",
      milestoneLabel: buildTimelineMilestoneLabel("completed_turn", input.currentTurn),
    };
  }

  if (perTurn <= 0) {
    return {
      placedShares,
      remainingShares: remaining,
      estimatedInitialPlacement: 0,
      earliestFinishTurn: null,
      timingKind: "waiting_market",
      milestoneLabel: buildTimelineMilestoneLabel("waiting_market", null),
    };
  }

  const estimatedInitialPlacement = Math.min(remaining, perTurn);
  const turnsNeeded = Math.max(1, Math.ceil(remaining / perTurn));
  const earliestFinishTurn = input.currentTurn + turnsNeeded;

  return {
    placedShares,
    remainingShares: remaining,
    estimatedInitialPlacement,
    earliestFinishTurn,
    timingKind: "earliest_finish",
    milestoneLabel: buildTimelineMilestoneLabel("earliest_finish", earliestFinishTurn),
  };
}

export function estimateInfraProjectFinishTurn(input: {
  progress: number;
  buildDuration: number;
  fundingLevel: "slowed" | "standard" | "crashed";
  currentTurn: number;
}): number | null {
  const remaining = Math.max(0, input.buildDuration - input.progress);
  if (remaining === 0) return input.currentTurn;
  const speed = input.fundingLevel === "crashed" ? 2 : input.fundingLevel === "slowed" ? 0.5 : 1;
  return input.currentTurn + Math.ceil(remaining / speed);
}
