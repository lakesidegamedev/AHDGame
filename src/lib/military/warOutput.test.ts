import { describe, expect, it } from "vitest";
import { buildDisasterEffectsByState } from "@/lib/crises/disasterMarginPenalty";
import { sectorCrisisEffects } from "@/lib/crises/rules/sectorCrisisEffects";
import { buildMarketContext } from "@/lib/market/marketContext";
import { WAR_OUTPUT_LOSS_MAX, warOutputCuts } from "./warOutput";

type Conflict = Parameters<typeof warOutputCuts>[0][number];
const war = (over: Partial<Conflict>): Conflict => ({
  _id: "w1",
  conflictId: 7,
  name: "River War",
  status: "active",
  hostCountry: "DE",
  control: 75,
  controlStart: 50,
  ...over,
});

describe("warOutputCuts", () => {
  it("cuts output in the host country by how far the front has moved", () => {
    const [cut] = warOutputCuts([war({})]);
    expect(cut).toMatchObject({
      name: "River War",
      countryIds: ["DE"],
      href: "/world/conflicts/7",
      v2Output: { productionCuts: [{ sectorType: null, points: -WAR_OUTPUT_LOSS_MAX / 2 }] },
    });
  });

  it("does nothing once the war ends or while the front has not moved", () => {
    expect(warOutputCuts([war({ status: "resolved" }), war({ control: 50 })])).toEqual([]);
  });

  it("takes the worst war on shared ground instead of adding them up", () => {
    const cuts = warOutputCuts([
      war({}),
      war({ _id: "w2", name: "Hill War", control: 100, hostEntities: ["DE", "PL"] }),
    ]);
    expect(cuts.map((c) => [c.name, c.countryIds[0]])).toEqual([
      ["Hill War", "DE"],
      ["Hill War", "PL"],
    ]);
  });

  it("gives the factory page the same cut the turn applies", () => {
    const cuts = warOutputCuts([war({ control: 100 })]);
    const turn = buildDisasterEffectsByState(cuts, () => ["BY"]).get("BY")!;
    const page = sectorCrisisEffects(
      cuts,
      { sectorType: "retail", plantsStartTurn: 1 },
      50,
      buildMarketContext("plants", { rampTurns: 1 })
    );
    expect(turn.map((e) => e.value)).toEqual([-WAR_OUTPUT_LOSS_MAX]);
    expect(page.rows).toMatchObject([{ href: "/world/conflicts/7", outputPercent: -15 }]);
    expect(page.outputPercent).toBeCloseTo(-15);
  });
});
