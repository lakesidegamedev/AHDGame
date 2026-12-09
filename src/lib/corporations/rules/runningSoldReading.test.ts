import { describe, expect, it } from "vitest";
import { buildRunningSoldView, formatSellingTileValue } from "./runningSoldReading";

describe("buildRunningSoldView", () => {
  it("shows 100% internal plants in internal tone instead of red 0% sold", () => {
    const view = buildRunningSoldView({ fill: 0, band: "low", ownSiteShare: 1 });
    expect(view.kind).toBe("internal");
    expect(view.placedPct).toBe(100);
    expect(view.unsoldPct).toBe(0);
    expect(view.band).toBe("high");
    expect(view.tone).toBe("internal");
    expect(view.compactValue).toBe("100% int");
    expect(view.compactSub).toBeNull();
    expect(view.fullLabel).toBe("Internal");
    expect(view.fullValue).toBe("100%");
  });

  it("warns on partially placed internal-only plants that leave real output unsold", () => {
    const view = buildRunningSoldView({ fill: 0, band: "low", ownSiteShare: 0.3 });
    expect(view.kind).toBe("internal");
    expect(view.placedPct).toBe(30);
    expect(view.unsoldPct).toBe(70);
    expect(view.band).toBe("low");
    expect(view.tone).toBe("error");
    expect(view.compactValue).toBe("30% int");
  });

  it("reconciles mixed external + internal shares to total placed without painting healthy sites red", () => {
    const view = buildRunningSoldView({ fill: 0.19, band: "low", ownSiteShare: 0.81 });
    expect(view.kind).toBe("mixed");
    expect(view.soldPct).toBe(19);
    expect(view.ownSitesPct).toBe(81);
    expect(view.placedPct).toBe(100);
    expect(view.unsoldPct).toBe(0);
    expect(view.band).toBe("high");
    expect(view.tone).toBe("success");
    expect(view.compactValue).toBe("100%");
    expect(view.compactSub).toBe("19% sold · 81% int");
    expect(view.fullLabel).toBe("Placed");
    expect(view.fullValue).toBe("100%");
    expect(view.fullSub).toBe("19% sold · 81% own");
  });

  it("keeps genuinely struggling mixed plants in error tone and sums sold + own + unsold to 100", () => {
    const view = buildRunningSoldView({ fill: 0.1, band: "low", ownSiteShare: 0.2 });
    expect(view.kind).toBe("mixed");
    expect(view.placedPct).toBe(30);
    expect(view.unsoldPct).toBe(70);
    expect((view.soldPct ?? 0) + (view.ownSitesPct ?? 0) + (view.unsoldPct ?? 0)).toBe(100);
    expect(view.tone).toBe("error");
    expect(view.compactValue).toBe("30%");
    expect(view.compactSub).toBe("10% sold · 20% int");
  });

  it("caps sold + ownSites at 100% when receipts slightly overlap", () => {
    const view = buildRunningSoldView({ fill: 0.54, band: "medium", ownSiteShare: 0.48 });
    expect(view.soldPct).toBe(54);
    expect(view.ownSitesPct).toBe(46);
    expect(view.placedPct).toBe(100);
    expect(view.unsoldPct).toBe(0);
  });

  it("keeps pure external plants unchanged", () => {
    const view = buildRunningSoldView({ fill: 0.66, band: "medium", ownSiteShare: null });
    expect(view.kind).toBe("external");
    expect(view.tone).toBe("warning");
    expect(view.compactValue).toBe("66%");
    expect(view.compactSub).toBeNull();
    expect(view.fullLabel).toBe("Sold");
    expect(view.fullValue).toBe("66%");
  });

  it("preserves band-only output for fogged rivals", () => {
    const view = buildRunningSoldView({ fill: null, band: "high", ownSiteShare: null });
    expect(view.kind).toBe("band");
    expect(view.tone).toBe("success");
    expect(view.compactValue).toBe("High");
    expect(view.fullValue).toBe("High");
  });
});

describe("formatSellingTileValue", () => {
  it("omits 0% sold for fully internal sectors", () => {
    expect(formatSellingTileValue({ sold: 0, ownSites: 1 })).toBe("100% to own sites");
  });

  it("lists both shares for mixed sectors and only sold for external sectors", () => {
    expect(formatSellingTileValue({ sold: 0.19, ownSites: 0.81 })).toBe(
      "19% sold, 81% to own sites"
    );
    expect(formatSellingTileValue({ sold: 0.92, ownSites: 0 })).toBe("92% sold");
    expect(formatSellingTileValue({ sold: null, ownSites: 0 })).toBe("n/a");
  });
});
