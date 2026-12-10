import { describe, expect, it } from "vitest";
import {
  historicDefaultGdpCatchup,
  projectSovereignDefaultAftermath,
  sovereignDefaultGdpRetention,
} from "./aftermath";

describe("sovereign default aftermath", () => {
  const repudiate = { lastDefaultTurn: 388, crisisChoice: "repudiate" } as const;
  const restructure = { lastDefaultTurn: 136, crisisChoice: "restructure" } as const;

  it("uses the original resolution date for lasting effects and skips expired installments", () => {
    expect(projectSovereignDefaultAftermath(repudiate, 554)).toMatchObject({
      creditCeiling: "BB",
      nextCreditStepTurn: 628,
      expiresTurn: 964,
      approvalPoints: -12 * (410 / 576),
    });
    expect(projectSovereignDefaultAftermath(restructure, 554)).toMatchObject({
      creditCeiling: "AA",
      expiresTurn: 616,
    });
    expect(sovereignDefaultGdpRetention(repudiate, 554)).toBe(1);
    expect(sovereignDefaultGdpRetention(restructure, 554)).toBe(1);
  });

  it("phases out credit ceilings and approval without changing the resolution date", () => {
    expect(projectSovereignDefaultAftermath(repudiate, 483)?.creditCeiling).toBe("B");
    expect(projectSovereignDefaultAftermath(repudiate, 484)?.creditCeiling).toBe("BB");
    expect(projectSovereignDefaultAftermath(repudiate, 963)?.creditCeiling).toBe("AA");
    expect(projectSovereignDefaultAftermath(repudiate, 964)).toBeNull();
    expect(projectSovereignDefaultAftermath(restructure, 616)).toBeNull();
    expect(projectSovereignDefaultAftermath(repudiate, 387)).toBeNull();
  });

  it.each([
    [repudiate, 3, 0.88],
    [restructure, 2, 0.94],
  ] as const)(
    "applies the total output loss over exactly the scheduled turns",
    (history, turns, retention) => {
      const start = history.lastDefaultTurn;
      expect(sovereignDefaultGdpRetention(history, start)).toBe(1);
      const installments = Array.from({ length: turns }, (_, i) =>
        sovereignDefaultGdpRetention(history, start + i + 1)
      );
      expect(installments.reduce((output, installment) => output * installment, 1)).toBeCloseTo(
        retention,
        12
      );
      expect(sovereignDefaultGdpRetention(history, start + turns + 1)).toBe(1);
    }
  );

  it("keeps IMF bailouts and monetization on their existing mechanics", () => {
    for (const crisisChoice of ["bailout", "monetize", null] as const) {
      const history = { lastDefaultTurn: 500, crisisChoice };
      expect(projectSovereignDefaultAftermath(history, 501)).toBeNull();
      expect(sovereignDefaultGdpRetention(history, 501)).toBe(1);
    }
  });

  it("models a completed missed shock without counting an acute installment twice", () => {
    expect(historicDefaultGdpCatchup(repudiate, 390)).toBeNull();
    const repudiation = historicDefaultGdpCatchup(repudiate, 554)!;
    const restructuring = historicDefaultGdpCatchup(restructure, 554)!;
    expect(repudiation.turns).toBe(96);
    expect(repudiation.retentionPerTurn ** repudiation.turns).toBeCloseTo(0.88, 12);
    expect(restructuring.retentionPerTurn ** restructuring.turns).toBeCloseTo(0.94, 12);
  });
});
