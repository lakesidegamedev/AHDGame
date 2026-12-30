import { describe, expect, it } from "vitest";
import {
  demandSeverityForClauses,
  estimatePeaceAcceptance,
  validatePeaceTreatyBundle,
} from "./peaceTreatyBundle";

describe("peaceTreatyBundle rules", () => {
  it("allows compatible multi-clause deals and rejects white_peace mixed with demands", () => {
    expect(
      validatePeaceTreatyBundle([
        { kind: "indemnity", payer: "RU", amount: 5_000_000 },
        { kind: "demilitarisation", turns: 48 },
      ]).ok
    ).toBe(true);

    expect(
      validatePeaceTreatyBundle([{ kind: "white_peace" }, { kind: "demilitarisation", turns: 48 }])
        .ok
    ).toBe(false);
  });

  it("scores easier deals higher when enemy is exhausted and losing ground", () => {
    const winning = estimatePeaceAcceptance({
      ownControlPct: 78,
      ownExhaustion: -2,
      enemyExhaustion: -12,
      demandSeverity: demandSeverityForClauses([{ kind: "demilitarisation", turns: 24 }]),
    });
    const losing = estimatePeaceAcceptance({
      ownControlPct: 30,
      ownExhaustion: -10,
      enemyExhaustion: -1,
      demandSeverity: demandSeverityForClauses([
        { kind: "regime_change", targetSystem: "presidential" },
      ]),
    });
    expect(winning).toBeGreaterThan(losing);
  });
});
