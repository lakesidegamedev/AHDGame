/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    view.pendingTransitions = [];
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

  it("blocks starting a merge upfront when either corporation has an active transition", () => {
    const view = baseView();
    render(
      <GroupRestructureModal
        modal={{ kind: "merge", fromId: "sub-1" }}
        data={view}
        busy={false}
        onClose={vi.fn()}
        onSubmit={vi.fn(async () => ({ ok: true as const, payload: {} }))}
      />
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "already has a merger or sector transfer"
    );
    expect(
      (screen.getByRole("button", { name: /Start merger/ }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("reconciles base fee + speedup surcharge = total upfront when speeding up to 12t", async () => {
    const view = baseView();
    view.pendingTransitions = [];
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

  it("warns about the full fee and cooldown before cancelling a handoff", () => {
    const data = baseView();
    data.pendingTransitions = [
      {
        id: "handoff",
        kind: "transfer",
        sectorIds: ["one"],
        fromName: "Parent",
        toName: "Sub",
        fromCorpId: "parent-1",
        toCorpId: "sub-1",
        startedTurn: 498,
        endsTurn: 510,
        totalTurns: 12,
        marginPenaltyPts: -6,
        upfrontFeeAnchor: 650000,
        advisoryPerTurnAnchor: 40000,
        advisorySchedules: [],
      },
    ];
    const onSubmit = vi.fn(async () => ({ ok: true as const, payload: {} }));
    render(
      <GroupRestructureModal
        modal={{ kind: "cancel_transfer", transitionId: "handoff" }}
        data={data}
        busy={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );
    expect(
      screen.getByText((t) => t.includes("non-refundable") && t.includes("24 turns"))
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Speed up" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel handoff" }));
    expect(onSubmit).toHaveBeenCalledWith(
      { action: "cancel_transfer", transitionId: "handoff" },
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

  it("folds subsidiary bond payoff directly into parent merger upfront cost without blocking", async () => {
    const view = baseView();
    view.pendingTransitions = [];
    view.parentCashAnchor = 500_000_000;
    view.members[1].liquidCapitalAnchor = 900_000;
    view.members[1].currentDebtAnchor = 81_000;
    view.members[1].outstandingBondCount = 2;
    view.members[1].bondPayoffAnchor = 81_000;
    view.members[1].imfDebtAnchor = 0;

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

    // No pre-merge payoff blocker panel when parent covers fee + bond payoff.
    expect(screen.queryByTestId("merge-bond-payoff-panel")).toBeNull();
    // Base fee (10M) + Bond payoff (81k) = Total upfront (10,081,000).
    expect(
      screen.getByText("Base integration fee (80% financial services / 20% filing)")
        .nextElementSibling?.textContent
    ).toBe("A10000000");
    expect(
      screen.getByText("Bond payoff (2 bonds on Sub One)").nextElementSibling?.textContent
    ).toBe("A81000");
    expect(screen.getByText("Total upfront (paid by parent)").nextElementSibling?.textContent).toBe(
      "A10081000"
    );
    expect(screen.getByText("Transfers on completion").nextElementSibling?.textContent).toContain(
      "investment holdings"
    );

    const startBtn = screen.getByRole("button", {
      name: "Start merger (24t)",
    }) as HTMLButtonElement;
    expect(startBtn.disabled).toBe(false);
    fireEvent.click(startBtn);
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "merge",
          fromCorpId: "sub-1",
          toCorpId: "parent-1",
        }),
        "parent-1"
      );
    });
  });

  it("shows subsidiary-first bond payoff fallback only when parent cash alone is short", async () => {
    const view = baseView();
    view.pendingTransitions = [];
    // Base fee is 10M, bond payoff is 2.5M (12.5M total); parent only has 11.6M, sub has 900k.
    view.parentCashAnchor = 11_600_000;
    view.members[1].liquidCapitalAnchor = 900_000;
    view.members[1].currentDebtAnchor = 3_000_000;
    view.members[1].outstandingBondCount = 2;
    view.members[1].bondPayoffAnchor = 2_500_000;
    view.members[1].imfDebtAnchor = 0;

    const onSubmit = vi.fn(async () => ({ ok: true as const, payload: {} }));
    const onPayoffBonds = vi.fn(async () => ({ ok: true as const, payload: { bondsMatured: 2 } }));

    const { rerender } = render(
      <GroupRestructureModal
        modal={{ kind: "merge", fromId: "sub-1" }}
        data={view}
        busy={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        onPayoffBonds={onPayoffBonds}
      />
    );

    const panel = screen.getByTestId("merge-bond-payoff-panel");
    expect(within(panel).getByText("2 bonds · A2500000")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /Start merger/ }) as HTMLButtonElement).disabled
    ).toBe(true);

    // Switch to Subsidiary cash first: 900k from sub + 1.6M from parent = 2.5M total.
    fireEvent.click(within(panel).getByRole("button", { name: "Subsidiary cash first" }));
    expect(within(panel).getByText("From Sub One cash").nextElementSibling?.textContent).toBe(
      "A900000"
    );
    expect(within(panel).getByText("From parent cash").nextElementSibling?.textContent).toBe(
      "A1600000"
    );
    expect(within(panel).getByText("Bond payoff total").nextElementSibling?.textContent).toBe(
      "A2500000"
    );

    fireEvent.click(within(panel).getByRole("button", { name: "Pay off bonds (A2500000)" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Confirm payoff (A2500000)" }));
    await waitFor(() => {
      expect(onPayoffBonds).toHaveBeenCalledWith("sub-1", "parent-1", "subsidiary_first");
    });

    const clearedView = baseView();
    clearedView.pendingTransitions = [];
    clearedView.parentCashAnchor = 10_000_000;
    clearedView.members[1].liquidCapitalAnchor = 0;
    clearedView.members[1].currentDebtAnchor = 0;
    clearedView.members[1].outstandingBondCount = 0;
    clearedView.members[1].bondPayoffAnchor = 0;
    clearedView.members[1].imfDebtAnchor = 0;
    rerender(
      <GroupRestructureModal
        modal={{ kind: "merge", fromId: "sub-1" }}
        data={clearedView}
        busy={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        onPayoffBonds={onPayoffBonds}
      />
    );

    expect(screen.queryByTestId("merge-bond-payoff-panel")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("were paid off");
    expect(
      (screen.getByRole("button", { name: /Start merger/ }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("shows distinct alerts for IMF-managed bonds, IMF facility debt, and negative subsidiary cash", () => {
    const imfBondsView = baseView();
    imfBondsView.pendingTransitions = [];
    imfBondsView.members[1].outstandingBondCount = 1;
    imfBondsView.members[1].bondPayoffAnchor = 500_000;
    imfBondsView.members[1].imfBailoutActive = true;
    imfBondsView.members[1].imfDebtAnchor = 0;
    imfBondsView.members[1].liquidCapitalAnchor = 500_000;

    const { rerender } = render(
      <GroupRestructureModal
        modal={{ kind: "merge", fromId: "sub-1" }}
        data={imfBondsView}
        busy={false}
        onClose={vi.fn()}
        onSubmit={vi.fn(async () => ({ ok: true as const, payload: {} }))}
      />
    );
    expect(screen.getByRole("alert").textContent).toContain("IMF restructuring");
    expect(
      (screen.getByRole("button", { name: /Start merger/ }) as HTMLButtonElement).disabled
    ).toBe(true);

    const imfView = baseView();
    imfView.pendingTransitions = [];
    imfView.members[1].outstandingBondCount = 0;
    imfView.members[1].bondPayoffAnchor = 0;
    imfView.members[1].imfDebtAnchor = 4_000_000;
    imfView.members[1].liquidCapitalAnchor = 500_000;

    rerender(
      <GroupRestructureModal
        modal={{ kind: "merge", fromId: "sub-1" }}
        data={imfView}
        busy={false}
        onClose={vi.fn()}
        onSubmit={vi.fn(async () => ({ ok: true as const, payload: {} }))}
      />
    );
    expect(screen.getByRole("alert").textContent).toContain("IMF facility");
    expect(
      (screen.getByRole("button", { name: /Start merger/ }) as HTMLButtonElement).disabled
    ).toBe(true);

    const negView = baseView();
    negView.pendingTransitions = [];
    negView.members[1].outstandingBondCount = 0;
    negView.members[1].bondPayoffAnchor = 0;
    negView.members[1].imfDebtAnchor = 0;
    negView.members[1].liquidCapitalAnchor = -250_000;

    rerender(
      <GroupRestructureModal
        modal={{ kind: "merge", fromId: "sub-1" }}
        data={negView}
        busy={false}
        onClose={vi.fn()}
        onSubmit={vi.fn(async () => ({ ok: true as const, payload: {} }))}
      />
    );
    expect(screen.getByRole("alert").textContent).toContain("negative cash");
    expect(
      (screen.getByRole("button", { name: /Start merger/ }) as HTMLButtonElement).disabled
    ).toBe(true);
  });
});
