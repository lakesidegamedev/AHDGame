import { describe, expect, it, vi } from "vitest";
import { postLockReportingSteps } from "./postLockReportingPhases";
import { getLedgerBalanceSnapshotPhases } from "./registry/ledgerBalanceSnapshot";

vi.mock("@/lib/banking/publishLoanInterest", () => ({
  publishBankLoanInterestHistory: vi.fn(async () => {}),
}));

describe("closing money supply", () => {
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
