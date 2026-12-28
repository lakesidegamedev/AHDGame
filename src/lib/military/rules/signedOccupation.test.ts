import { describe, expect, it } from "vitest";
import {
  occupationPoleVictor,
  signedOccupationShift,
  signedPoleSide,
  signedToLegacyControl,
  summarizeSignedFront,
  toSignedControl,
} from "./signedOccupation";

describe("signedOccupation rules", () => {
  it("converts legacy host_0_100 control onto signed [-100, +100]", () => {
    expect(toSignedControl({ control: 35, hostSide: "A" })).toBe(35);
    expect(toSignedControl({ control: 70, hostSide: "B" })).toBe(-30);
    expect(toSignedControl({ control: 50 })).toBe(0);
    expect(toSignedControl({ occupationScale: "signed_100", signedControl: -42, control: 0 })).toBe(
      -42
    );
  });

  it("maps signed control back onto legacy [0, 100] safely", () => {
    expect(signedToLegacyControl(40, "A")).toBe(40);
    expect(signedToLegacyControl(-25, "A")).toBe(0);
    expect(signedToLegacyControl(-25, "B")).toBe(75);
    expect(signedToLegacyControl(25, "B")).toBe(100);
    expect(signedToLegacyControl(0)).toBe(50);
  });

  it("allows counter-invasion past the border in both directions", () => {
    const afterPush = signedOccupationShift({
      signedControl: 2,
      winner: "A",
      margin: 45,
      loserRetreated: false,
      turnsElapsed: 60,
    });
    expect(afterPush).toBe(-3);

    const resisted = signedOccupationShift({
      signedControl: 50,
      winner: "B",
      margin: 45,
      loserRetreated: false,
      turnsElapsed: 60,
      resistancePenalty: 0.2,
    });
    expect(resisted).toBeCloseTo(54, 4);
  });

  it("does not apply partisan resistance while liberating home soil", () => {
    const liberating = signedOccupationShift({
      signedControl: 60,
      winner: "A",
      margin: 45,
      loserRetreated: false,
      turnsElapsed: 60,
      resistancePenalty: 0.3,
    });
    expect(liberating).toBeCloseTo(55, 4);
  });

  it("declares signed pole victors only after war maturity and pole stamp", () => {
    expect(signedPoleSide(-100)).toBe("A");
    expect(signedPoleSide(100)).toBe("B");
    expect(signedPoleSide(10)).toBeNull();

    expect(
      occupationPoleVictor({
        type: "interstate",
        status: "active",
        occupationScale: "signed_100",
        signedControl: -100,
        control: 0,
        startTurn: 10,
        currentTurn: 20,
        poleSide: "A",
        poleSinceTurn: 19,
      })
    ).toBeNull();

    expect(
      occupationPoleVictor({
        type: "interstate",
        status: "active",
        occupationScale: "signed_100",
        signedControl: -100,
        control: 0,
        startTurn: 10,
        currentTurn: 40,
        poleSide: "A",
        poleSinceTurn: 38,
      })
    ).toBe("A");
  });

  it("formats front summaries without em or en dashes", () => {
    expect(summarizeSignedFront(22.4).label).toBe("+22.4% into Side A");
    expect(summarizeSignedFront(-18).label).toBe("-18.0% into Side B");
    expect(summarizeSignedFront(0).label).toBe("0.0% at pre-war border");
  });
});
