import { describe, expect, it, vi } from "vitest";
import { postLockReportingSteps } from "./postLockReportingPhases";
import { getLedgerBalanceSnapshotPhases } from "./registry/ledgerBalanceSnapshot";
import {
  appendMacroTelemetry,
  resolveLongHorizonContext,
} from "@/lib/telemetry/longHorizon/telemetry";
import { snapshotApprovalsForTurn } from "@/lib/utils/approvalSnapshotRun";
import { snapshotMetricHistory } from "@/lib/metricHistory";

vi.mock("@/lib/nationalGoals/nationalGoals", () => ({
  advanceNationalGoals: vi.fn(async () => ({ set: 0, met: 0 })),
}));
vi.mock("@/lib/banking/publishLoanInterest", () => ({
  publishBankLoanInterestHistory: vi.fn(async () => {}),
}));
vi.mock("@/lib/telemetry/longHorizon/telemetry", () => ({
  appendMacroTelemetry: vi.fn(),
  resolveLongHorizonContext: vi.fn(),
  resolveLongHorizonWorld: vi.fn(),
}));
vi.mock("@/lib/utils/approvalSnapshotRun", () => ({ snapshotApprovalsForTurn: vi.fn() }));
vi.mock("@/lib/metricHistory", () => ({ snapshotMetricHistory: vi.fn() }));

describe("closing telemetry context", () => {
  it("resolves once and passes the same context to approval and macro telemetry", async () => {
    const telemetry = { worldId: "test-world" } as NonNullable<
      Awaited<ReturnType<typeof resolveLongHorizonContext>>
    >;
    vi.mocked(resolveLongHorizonContext).mockResolvedValueOnce(telemetry);
    vi.mocked(snapshotApprovalsForTurn).mockResolvedValueOnce({
      countriesProcessed: 6,
      guestsReleased: [],
    });
    vi.mocked(snapshotMetricHistory).mockResolvedValueOnce(12);
    const context = { db: {}, newTurn: 4, phaseResults: {} };
    const runtime = {
      runPhase: async (name: string, run: () => Promise<unknown>) =>
        name === "approvalSnapshot" || name === "metricHistory" ? run() : null,
    };

    const reports = postLockReportingSteps.find((step) => step.key === "closingReports")!;
    await reports.execute(context as never, runtime as never);

    expect(resolveLongHorizonContext).toHaveBeenCalledExactlyOnceWith(context.db, 4);
    expect(snapshotApprovalsForTurn).toHaveBeenCalledWith(
      context.db,
      4,
      telemetry,
      false,
      0,
      false
    );
    expect(snapshotMetricHistory).toHaveBeenCalledWith(context.db, 4);
    expect(appendMacroTelemetry).toHaveBeenCalledWith(context.db, telemetry, 4);
    expect(context.phaseResults).toMatchObject({
      approvalSnapshot: { countriesProcessed: 6 },
      metricHistory: { snapshotsTaken: 12 },
    });
  });
});

describe("closing money supply", () => {
  it("does not fetch turnover for an excluded vital signs report", async () => {
    const db = { collection: vi.fn() };
    const runtime = {
      isPhaseEligible: (name: string) => name !== "economicVitalSigns",
      runPhase: async () => null,
    };
    const reports = postLockReportingSteps.find((step) => step.key === "closingReports")!;
    await reports.execute({ db, newTurn: 50, phaseResults: {} } as never, runtime as never);
    expect(db.collection).not.toHaveBeenCalled();
  });

  it("runs after the lock and before economic vital signs", async () => {
    const inLock = getLedgerBalanceSnapshotPhases()[0]!;
    const phases: string[] = [];
    const runtime = {
      runPhase: vi.fn(async (name: string) => {
        phases.push(name);
        return null;
      }),
      markPhaseSkipped: vi.fn(async () => {}),
    };
    await inLock.execute(
      { db: {}, newTurn: 4, config: { ledgerShadow: true }, phaseResults: {} } as never,
      runtime as never
    );
    expect(phases).not.toContain("moneySupplySnapshot");

    const reports = postLockReportingSteps.find((step) => step.key === "closingReports")!;
    await reports.execute(
      { db: {}, newTurn: 4, gameNow: new Date(), phaseResults: {} } as never,
      runtime as never
    );
    expect(phases.indexOf("moneySupplySnapshot")).toBeLessThan(
      phases.indexOf("economicVitalSigns")
    );
  });
  it("waits for the three source snapshots while other closing reports are still running", async () => {
    const phases: string[] = [];
    const waitFor = new Map<string, () => void>();
    const pending = new Set([
      "approvalSnapshot",
      "stockExchangeSnapshot",
      "wealthListSnapshot",
      "moneySupplySnapshot",
    ]);
    const runtime = {
      runPhase: vi.fn(async (name: string) => {
        phases.push(name);
        if (pending.has(name)) await new Promise<void>((resolve) => waitFor.set(name, resolve));
        return null;
      }),
    };
    const reports = postLockReportingSteps.find((step) => step.key === "closingReports")!;
    const completed = vi.fn();
    const running = reports
      .execute(
        { db: {}, newTurn: 4, gameNow: new Date(), phaseResults: {} } as never,
        runtime as never
      )
      .then(completed);
    expect(phases).toEqual(expect.arrayContaining([...pending]));

    waitFor.get("stockExchangeSnapshot")!();
    waitFor.get("wealthListSnapshot")!();
    expect(phases).not.toContain("economicVitalSigns");

    waitFor.get("moneySupplySnapshot")!();
    await vi.waitFor(() => expect(phases).toContain("economicVitalSigns"));
    expect(completed).not.toHaveBeenCalled();

    waitFor.get("approvalSnapshot")!();
    await running;
    expect(completed).toHaveBeenCalledOnce();
  });
});
