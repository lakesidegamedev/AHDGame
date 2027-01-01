import { describe, expect, it } from "vitest";
import { describeSwitchChanges, diffSwitches, readSwitches } from "./switchChanges";

describe("readSwitches", () => {
  it("keeps on/off settings, stages and modes", () => {
    expect(
      readSwitches({
        fomcEnabled: false,
        producerDemandScaleRampStage: 2,
        marketSystemMode: "funded",
      })
    ).toEqual({ fomcEnabled: false, producerDemandScaleRampStage: 2, marketSystemMode: "funded" });
  });

  it("never records webhooks, names or other free text", () => {
    expect(
      readSwitches({
        _id: "default",
        discordGameWebhookUrl: "https://example.test/secret",
        maintenanceEnabledBy: "someone",
        bankConstructionAdmissionClosingToken: "abc",
        altScoring: { weight: 1 },
      })
    ).toEqual({});
  });

  it("skips numbers the turn writes for itself", () => {
    expect(readSwitches({ commodityNominalPriceIndex: 1.2, marketGuardReferenceTurn: 9 })).toEqual(
      {}
    );
  });

  it("reads a missing config as no settings", () => {
    expect(readSwitches(null)).toEqual({});
  });
});

describe("diffSwitches", () => {
  it("reports changed, new and removed settings and nothing else", () => {
    const changes = diffSwitches({ a: 1, b: true, gone: 3 }, { a: 2, b: true, fresh: false });
    expect(changes).toEqual([
      { key: "a", from: 1, to: 2 },
      { key: "fresh", from: null, to: false },
      { key: "gone", from: 3, to: null },
    ]);
    expect(describeSwitchChanges(changes)).toBe(
      "a: 1 to 2; fresh: not set to false; gone: 3 to not set"
    );
  });

  it("is empty when nothing moved", () => {
    expect(diffSwitches({ a: 1 }, { a: 1 })).toEqual([]);
  });
});
