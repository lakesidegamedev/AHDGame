/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GroupRestructureModal } from "./GroupRestructureModals";
import type { GroupManagementView } from "./useGroupManagement";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatAmount: (n: number) => `A${Math.round(n)}` }),
}));

function baseView(): GroupManagementView {
  return {
    rootId: "parent-1",
    currentTurn: 500,
    canManage: true,
    parentCashAnchor: 500_000_000,
    pendingTransitions: [
      {
        id: "tr-merge-1",
        kind: "merge",
        fromCorpId: "sub-1",
        toCorpId: "parent-1",
        fromName: "Sub One",
        toName: "Parent Corp",
        dealMode: "wholly_owned",
        twoBanks: false,
        startedTurn: 494,
        endsTurn: 518,
        totalTurns: 24,
        baseTurns: 24,
        baseIntegrationFeeAnchor: 10_000_000,
        speedupFeeAnchor: 0,
        marginPenaltyPts: -10,
        upfrontFeeAnchor: 10_000_000,
        buyoutPaidAnchor: 0,
        advisoryPerTurnAnchor: 8_000_000 / 24,
        advisorySchedules: [{ startTurn: 495, endTurn: 518, perTurnAnchor: 8_000_000 / 24 }],
      },
    ],
    members: [
      {
        id: "parent-1",
        pathId: "1",
        name: "Parent Corp",
        isRoot: true,
        isPrivate: true,
        isFormalized: false,
        primaryType: "manufacturing",
        secondaryType: null,
        marketCapAnchor: 1_000_000_000,
        parentDividendFloorPct: 0,
        bankCharter: null,
        lastGroupMergeTurn: null,
        mergeCooldownLeft: 0,
        transferCooldownLeft: 0,
        focusCooldownLeft: 0,
        focusPenaltyLeft: 0,
        restructuringMarginPenaltyPts: 0,
        sectors: [],
      },
      {
        id: "sub-1",
        pathId: "2",
        name: "Sub One",
        isRoot: false,
        isPrivate: false,
        tickerSymbol: "SUB1",
        isFormalized: true,
        primaryType: "energy",
        secondaryType: null,
        marketCapAnchor: 150_000_000,
        parentControl: { corporationId: "parent-1", votingPercent: 100 },
        parentDividendFloorPct: 0,
        bankCharter: null,
        lastGroupMergeTurn: null,
        mergeCooldownLeft: 0,
        transferCooldownLeft: 0,
        focusCooldownLeft: 0,
        focusPenaltyLeft: 0,
        restructuringMarginPenaltyPts: 0,
        sectors: [],
      },
    ],
  } as unknown as GroupManagementView;
}

afterEach(cleanup);

describe("GroupRestructureModal merge cooldown, speedup, and cancel flows", () => {
  it("blocks starting a merge when fromCorp is on the 48-turn cooldown", () => {
    const view = baseView();
    view.members[1].lastGroupMergeTurn = 480;
    view.members[1].mergeCooldownLeft = 28;
    const onSubmit = vi.fn(async () => ({ ok: true as const, payload: {} }));

    render(
      <GroupRestructureModal
        modal={{ kind: "merge", fromId: "sub-1" }}
        data={view}
        busy={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "Sub One is on merger cooldown for 28 more turn(s)."
    );
    expect(
      (screen.getByRole("button", { name: /Start merger/ }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("reconciles base fee + speedup surcharge = total upfront when speeding up to 12t", async () => {
    const view = baseView();
    const onSubmit = vi.fn(async () => ({ ok: true as const, payload: {} }));

    render(
      <GroupRestructureModal
        modal={{ kind: "merge", fromId: "sub-1" }}
        data={view}
        busy={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    // Base fee for 150M sub: 2.5M + 5% * 150M = 10M.
    expect(
      screen.getByText("Base integration fee (80% financial services / 20% filing)")
        .nextElementSibling?.textContent
    ).toBe("A10000000");

    fireEvent.click(screen.getByRole("button", { name: "Fastest (12t)" }));
    // Speedup surcharge for 24t -> 12t = 3x base = 30M; total = 40M.
    expect(
      screen.getByText("Speedup advisory surcharge (100% financial services)").nextElementSibling
        ?.textContent
    ).toBe("A30000000");
    expect(screen.getByText("Total upfront (paid by parent)").nextElementSibling?.textContent).toBe(
      "A40000000"
    );

    fireEvent.click(screen.getByRole("button", { name: "Start merger (12t)" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "merge",
        fromCorpId: "sub-1",
        toCorpId: "parent-1",
        targetTurns: 12,
      }),
      "parent-1"
    );
  });

  it("shows exact unspent advisory refund in CancelMergeModal and submits cancel_merge", () => {
    const view = baseView();
    const onSubmit = vi.fn(async () => ({ ok: true as const, payload: {} }));

    render(
      <GroupRestructureModal
        modal={{ kind: "cancel_merge", transitionId: "tr-merge-1" }}
        data={view}
        busy={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    // 6 turns elapsed (495..500), 18 turns left (501..518) -> 6M refund, 2M delivered.
    expect(
      screen.getByText("Unspent financial services refund").nextElementSibling?.textContent
    ).toBe("A6000000 (18t)");
    expect(
      screen.getByText("Advisory spend already delivered").nextElementSibling?.textContent
    ).toBe("A2000000 (6t)");

    fireEvent.click(screen.getByRole("button", { name: "Cancel merger" }));
    expect(onSubmit).toHaveBeenCalledWith(
      { action: "cancel_merge", transitionId: "tr-merge-1" },
      "parent-1"
    );
  });

  it("quotes convex surcharge in ExpediteMergeModal down to 12t and submits expedite_merge", () => {
    const view = baseView();
    const onSubmit = vi.fn(async () => ({ ok: true as const, payload: {} }));

    render(
      <GroupRestructureModal
        modal={{ kind: "expedite_merge", transitionId: "tr-merge-1" }}
        data={view}
        busy={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    // Fastest cuts 518 -> 506 (12 turns total from startedTurn 494, saving 12 turns).
    fireEvent.click(screen.getByRole("button", { name: "Fastest (-12t)" }));
    expect(
      screen.getByText("Extra financial services fee (100% advisory)").nextElementSibling
        ?.textContent
    ).toBe("A30000000");

    fireEvent.click(screen.getByRole("button", { name: "Pay A30000000" }));
    expect(onSubmit).toHaveBeenCalledWith(
      {
        action: "expedite_merge",
        transitionId: "tr-merge-1",
        targetTotalTurns: 12,
      },
      "parent-1"
    );
  });
});
