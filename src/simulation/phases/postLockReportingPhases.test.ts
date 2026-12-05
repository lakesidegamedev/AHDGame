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
});
