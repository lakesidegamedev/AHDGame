import { describe, expect, it } from "vitest";
import { MEDIATION_ACCEPT_THRESHOLD, mediatedSettlement, peaceWillingness } from "./mediatedPeace";

const pair = { sideACountry: "RU", sideBCountry: "UKR" } as const;
const fresh = {
  exhaustion: 0,
  ownProgress: 0,
  enemyProgress: 0,
  turnsAtWar: 0,
  paysGdpShare: 0,
  receivesReparations: false,
  isLimited: false,
  enemyIsLimited: false,
};

describe("mediatedSettlement", () => {
  it("makes the payer the one who withdraws", () => {
    const built = mediatedSettlement({
      ...pair,
      clauses: [
        { kind: "indemnity", payer: "UKR", amount: 5 },
        { kind: "demilitarisation", turns: 240 },
      ],
      demilitarises: "RU",
    });
    expect(built).toEqual({
      ok: true,
      settlement: {
        term: { kind: "indemnity", payer: "UKR", amount: 5 },
        leaver: "UKR",
        other: "RU",
        limit: { countryId: "RU", turns: 240 },
      },
    });
  });

  it("refuses a payer or an arms limit outside the two leading countries", () => {
    expect(
      mediatedSettlement({ ...pair, clauses: [{ kind: "indemnity", payer: "US", amount: 5 }] }).ok
    ).toBe(false);
    expect(
      mediatedSettlement({ ...pair, clauses: [{ kind: "demilitarisation", turns: 240 }] }).ok
    ).toBe(false);
  });

  it("refuses terms a mediator cannot carry out", () => {
    expect(
      mediatedSettlement({
        ...pair,
        clauses: [{ kind: "regime_change", targetSystem: "presidential" }],
      }).ok
    ).toBe(false);
  });
});

describe("peaceWillingness", () => {
  it("does not end a war that has only just begun", () => {
    expect(peaceWillingness(fresh)).toBeLessThan(MEDIATION_ACCEPT_THRESHOLD);
  });

  it("lets a tired government sign and a winning one hold out", () => {
    const tired = { ...fresh, exhaustion: -8 };
    expect(peaceWillingness(tired)).toBeGreaterThanOrEqual(MEDIATION_ACCEPT_THRESHOLD);
    expect(peaceWillingness({ ...tired, ownProgress: 0.8 })).toBeLessThan(
      MEDIATION_ACCEPT_THRESHOLD
    );
  });

  it("counts reparations against the payer", () => {
    const tired = { ...fresh, exhaustion: -8 };
    expect(peaceWillingness({ ...tired, paysGdpShare: 0.1 })).toBeLessThan(peaceWillingness(tired));
  });

  it("is readier to stop against a stronger nuclear arsenal, and only the gap counts", () => {
    expect(peaceWillingness({ ...fresh, enemyDeterrence: 100 })).toBe(peaceWillingness(fresh) + 15);
    expect(peaceWillingness({ ...fresh, enemyDeterrence: 80, ownDeterrence: 80 })).toBe(
      peaceWillingness(fresh)
    );
  });
});
