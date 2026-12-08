import { describe, expect, it } from "vitest";
import {
  buildAutopilotNotice,
  buildBondMaturityNotice,
  buildCashArrearsNotice,
  formatTurnsLeftLabel,
} from "./corpNotices";

const fmt = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

describe("buildBondMaturityNotice", () => {
  const liveBond = (maturityTurn = 871, principalAnchor = 23_100_000) => [
    { principalAnchor, maturityTurn, matured: false, defaulted: false },
  ];

  it("returns null for non-CEOs or when no live bonds exist", () => {
    expect(
      buildBondMaturityNotice({
        isCeo: false,
        bonds: liveBond(),
        currentTurn: 777,
        cashAnchor: 100_000_000,
        retainedEarningsAnchor: null,
        formatAnchor: fmt,
      })
    ).toBeNull();

    expect(
      buildBondMaturityNotice({
        isCeo: true,
        bonds: [],
        currentTurn: 777,
        cashAnchor: 100_000_000,
        retainedEarningsAnchor: null,
        formatAnchor: fmt,
      })
    ).toBeNull();
  });

  it("formats a covered bond far from maturity as dismissible info without word salad", () => {
    const notice = buildBondMaturityNotice({
      isCeo: true,
      bonds: liveBond(568, 77_000_000),
      currentTurn: 505,
      cashAnchor: 10_000_000,
      retainedEarningsAnchor: 130_000_000,
      formatAnchor: fmt,
    });
    expect(notice).not.toBeNull();
    expect(notice?.tone).toBe("info");
    expect(notice?.dismissible).toBe(true);
    expect(notice?.persistentActionNeeded).toBe(false);
    expect(notice?.summary).toContain("$77,000,000 bond principal due turn 568 (63 turns).");
    expect(notice?.summary).toContain("Covered by projected cash");
  });

  it("marks an uncovered bond within 48 turns as non-dismissible error", () => {
    const notice = buildBondMaturityNotice({
      isCeo: true,
      bonds: liveBond(871, 23_100_000),
      currentTurn: 860,
      cashAnchor: 1_000_000,
      retainedEarningsAnchor: null,
      formatAnchor: fmt,
    });
    expect(notice?.tone).toBe("error");
    expect(notice?.dismissible).toBe(false);
    expect(notice?.persistentActionNeeded).toBe(true);
    expect(notice?.summary).toContain("Action needed: current cash short by $22,100,000.");
  });

  it("keeps a far-off projected shortfall dismissible with warning tone", () => {
    const notice = buildBondMaturityNotice({
      isCeo: true,
      bonds: liveBond(871, 23_100_000),
      currentTurn: 777,
      cashAnchor: 1_000_000,
      retainedEarningsAnchor: 100_000,
      formatAnchor: fmt,
    });
    expect(notice?.tone).toBe("warning");
    expect(notice?.dismissible).toBe(true);
    expect(notice?.summary).toContain("Projected cash short by $12,700,000.");
  });
});

describe("buildCashArrearsNotice", () => {
  it("hides arrears when fogged or when both paid and remaining are zero", () => {
    expect(
      buildCashArrearsNotice({
        fogged: false,
        arrears: { turn: 505, paidLastTurn: 0, remaining: 0 },
        formatLocal: fmt,
      })
    ).toBeNull();

    expect(
      buildCashArrearsNotice({
        fogged: true,
        arrears: { turn: 505, paidLastTurn: 500, remaining: 1_000 },
        formatLocal: fmt,
      })
    ).toBeNull();
  });

  it("shows warning when unpaid arrears remain", () => {
    const notice = buildCashArrearsNotice({
      fogged: false,
      arrears: { turn: 505, paidLastTurn: 1_100_000, remaining: 4_200_000 },
      formatLocal: fmt,
    });
    expect(notice?.tone).toBe("warning");
    expect(notice?.tag).toBe("Arrears");
    expect(notice?.summary).toContain("$4,200,000 unpaid arrears remaining");
    expect(notice?.summary).toContain("$1,100,000 settled on turn 505");
  });

  it("shows info confirmation when arrears were just cleared", () => {
    const notice = buildCashArrearsNotice({
      fogged: false,
      arrears: { turn: 505, paidLastTurn: 500_000, remaining: 0 },
      formatLocal: fmt,
    });
    expect(notice?.tone).toBe("info");
    expect(notice?.summary).toContain("Balance cleared");
  });
});

describe("buildAutopilotNotice", () => {
  it("stays silent when autopilot is off or has nothing pending", () => {
    expect(buildAutopilotNotice({ isCeo: true, autopilot: null })).toBeNull();
    expect(
      buildAutopilotNotice({ isCeo: true, autopilot: { advisories: [], proposals: {} } })
    ).toBeNull();
    expect(
      buildAutopilotNotice({
        isCeo: false,
        autopilot: { advisories: [{ kind: "borrow" }], proposals: { p1: { id: "p1" } } },
      })
    ).toBeNull();
  });

  it("counts pending proposals and advisories for the CEO", () => {
    const notice = buildAutopilotNotice({
      isCeo: true,
      autopilot: {
        advisories: [{ kind: "borrow" }],
        proposals: { p1: { id: "p1" }, p2: { id: "p2" } },
      },
    });
    expect(notice?.tag).toBe("Autopilot");
    expect(notice?.summary).toBe(
      "Autopilot has 2 pending proposals and 1 advisory waiting in CEO Office."
    );
  });
});

describe("formatTurnsLeftLabel", () => {
  it("formats remaining turns and due-now deadlines", () => {
    expect(formatTurnsLeftLabel({ dueTurn: 507, currentTurn: 507 })).toBe("by turn 507 (due now)");
    expect(formatTurnsLeftLabel({ dueTurn: 508, currentTurn: 507 })).toBe(
      "by turn 508 (1 turn left)"
    );
    expect(formatTurnsLeftLabel({ dueTurn: 512, currentTurn: 507 })).toBe(
      "by turn 512 (5 turns left)"
    );
  });
});
