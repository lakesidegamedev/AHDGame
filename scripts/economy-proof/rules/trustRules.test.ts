import { describe, expect, it } from "vitest";
import { pastCalls, trustIn, type PastCall } from "./trustRules";

const calls = (count: number, over: Partial<PastCall> = {}): PastCall[] =>
  Array.from({ length: count }, () => ({
    metric: "level.price:steel",
    after: 2,
    said: 0.2,
    real: 0.1,
    ...over,
  }));

describe("calls that were marked", () => {
  it("leaves out turns that were played and moves too small to call", () => {
    const forecast = [
      { metric: "level.price:steel", byTurn: [0.1, 0.1, 0.2] },
      { metric: "level.price:coal", byTurn: [0.1, 0.1, 0.001] },
      { metric: "level.price:gone", byTurn: [0.1, 0.1, 0.2] },
    ];
    const played = [
      { metric: "level.price:steel", byTurn: [0.1, 0.1, -0.3] },
      { metric: "level.price:coal", byTurn: [0.1, 0.1, 0.3] },
    ];
    expect(pastCalls(forecast, played, 2)).toEqual([
      { metric: "level.price:steel", after: 1, said: 0.2, real: -0.3 },
    ]);
  });
});

describe("how far to trust a call", () => {
  const call = { metric: "level.price:coal", after: 1, said: -0.3 };

  it("counts calls of the same kind, size and distance, over separate changes", () => {
    const history = [
      [...calls(9), ...calls(3, { real: -0.1 })],
      [...calls(8), ...calls(20, { after: 9 }), ...calls(20, { said: 0.02 })],
    ];
    expect(trustIn(call, history)).toEqual({ right: 17 / 20, calls: 20, changes: 2 });
  });

  it("uses other figures when this kind has too few", () => {
    const history = [[...calls(3), ...calls(12, { metric: "share.fill:steel", real: -0.1 })]];
    expect(trustIn(call, history)).toEqual({ right: 3 / 15, calls: 15, changes: 1 });
  });

  it("says nothing without enough calls, for a played turn or for no move", () => {
    expect(trustIn(call, [calls(9)])).toBeNull();
    expect(trustIn({ ...call, after: 0 }, [calls(50)])).toBeNull();
    expect(trustIn({ ...call, said: 0 }, [calls(50)])).toBeNull();
  });
});
