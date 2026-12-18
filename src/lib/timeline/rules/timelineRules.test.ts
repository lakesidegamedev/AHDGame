import { describe, expect, it } from "vitest";
import {
  buildTimelineMilestoneLabel,
  compareTimelineItems,
  computeShareIssuanceEstimate,
  estimateInfraProjectFinishTurn,
  filterTimelineItems,
  summarizeTimelineCounts,
} from "./timelineRules";
import type { TimelineItem } from "../types";

function makeItem(overrides: Partial<TimelineItem>): TimelineItem {
  return {
    id: "item:1",
    category: "politics",
    role: "personal",
    ownerLabel: "Player",
    title: "Test item",
    status: "in_progress",
    actionRequired: false,
    timingKind: "due_turn",
    milestoneLabel: "Due on turn 105",
    dueTurn: 105,
    dueAt: null,
    href: "/actions",
    ...overrides,
  };
}

describe("timelineRules", () => {
  it("formats clear milestone labels for each timing kind", () => {
    expect(buildTimelineMilestoneLabel("due_turn", 240)).toBe("Due on turn 240");
    expect(buildTimelineMilestoneLabel("estimated_finish", 245)).toBe(
      "Estimated finish on turn 245"
    );
    expect(buildTimelineMilestoneLabel("earliest_finish", 251)).toBe("Earliest finish on turn 251");
    expect(buildTimelineMilestoneLabel("waiting_market", null)).toBe(
      "Waiting for market placement"
    );
    expect(buildTimelineMilestoneLabel("completed_turn", 238)).toBe("Completed on turn 238");
  });

  it("sorts urgent active items first and completed items last", () => {
    const items: TimelineItem[] = [
      makeItem({
        id: "done",
        title: "Finished",
        status: "completed",
        completedTurn: 99,
        dueTurn: null,
      }),
      makeItem({ id: "later", title: "Later build", dueTurn: 120 }),
      makeItem({
        id: "soon",
        title: "Vote now",
        actionRequired: true,
        status: "action_required",
        dueTurn: 102,
      }),
      makeItem({
        id: "waiting",
        title: "Market wait",
        timingKind: "waiting_market",
        status: "waiting",
        dueTurn: null,
      }),
    ];

    const sorted = [...items].sort((a, b) =>
      compareTimelineItems(a, b, 100, Date.parse("2026-12-18T12:00:00Z"))
    );

    expect(sorted.map((i) => i.id)).toEqual(["soon", "later", "waiting", "done"]);
  });

  it("filters by role, category, corporation, and status and summarizes counts", () => {
    const items: TimelineItem[] = [
      makeItem({
        id: "p1",
        role: "personal",
        category: "politics",
        status: "action_required",
        actionRequired: true,
      }),
      makeItem({
        id: "m1",
        role: "corporation",
        category: "markets",
        corporationId: "c1",
        status: "waiting",
      }),
      makeItem({
        id: "c1",
        role: "corporation",
        category: "construction",
        corporationId: "c1",
        status: "stalled",
      }),
    ];

    expect(filterTimelineItems(items, { corporationId: "c1" }).map((i) => i.id)).toEqual([
      "m1",
      "c1",
    ]);
    expect(filterTimelineItems(items, { category: "politics", role: "personal" })).toHaveLength(1);
    expect(summarizeTimelineCounts(items)).toEqual({
      total: 3,
      actionRequired: 1,
      inProgress: 0,
      waiting: 1,
      stalled: 1,
      completed: 0,
    });
  });

  it("computes share issuance placement estimates and earliest finish turns", () => {
    const running = computeShareIssuanceEstimate({
      requestedShares: 4_000_000,
      remainingShares: 2_500_000,
      currentTurn: 240,
      estimatedSharesPerTurn: 500_000,
    });
    expect(running).toMatchObject({
      placedShares: 1_500_000,
      remainingShares: 2_500_000,
      estimatedInitialPlacement: 500_000,
      earliestFinishTurn: 245,
      timingKind: "earliest_finish",
      milestoneLabel: "Earliest finish on turn 245",
    });

    const waiting = computeShareIssuanceEstimate({
      requestedShares: 4_000_000,
      remainingShares: 4_000_000,
      currentTurn: 240,
    });
    expect(waiting).toMatchObject({
      timingKind: "waiting_market",
      milestoneLabel: "Waiting for market placement",
    });
  });

  it("estimates infrastructure completion turns across funding levels", () => {
    expect(
      estimateInfraProjectFinishTurn({
        progress: 4,
        buildDuration: 10,
        fundingLevel: "standard",
        currentTurn: 500,
      })
    ).toBe(506);
    expect(
      estimateInfraProjectFinishTurn({
        progress: 4,
        buildDuration: 10,
        fundingLevel: "crashed",
        currentTurn: 500,
      })
    ).toBe(503);
  });
});
