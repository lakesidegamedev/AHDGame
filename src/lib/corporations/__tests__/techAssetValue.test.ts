import { describe, expect, it } from "vitest";
import { computeTechAssetValueAnchor, createTechAssetValuation } from "../techAssetValue";
import { autoGrantedNodeIds, getTreeForType } from "@/lib/techTree/rules/selectors";
import { getResearchableDecades } from "@/lib/constants/techTree/decades";
import { TECH_ASSET_VALUE_PER_RD_ANCHOR } from "@/lib/constants/corporations";

const YEAR = 1991;

describe("computeTechAssetValueAnchor", () => {
  it("gives the era's free baseline grant no book value", () => {
    const granted = autoGrantedNodeIds("financial", YEAR);
    expect(granted.length).toBeGreaterThan(0);
    const value = computeTechAssetValueAnchor(
      { type: "financial", unlockedTechNodeIds: granted } as never,
      YEAR
    );
    expect(value).toBe(0);
  });

  it("values research in a decade the world can still research", () => {
    const researchable = new Set(getResearchableDecades(YEAR).map((d) => d.id));
    const node = getTreeForType("financial").find((n) => researchable.has(n.decadeId));
    expect(node).toBeDefined();
    const granted = autoGrantedNodeIds("financial", YEAR);
    const value = computeTechAssetValueAnchor(
      { type: "financial", unlockedTechNodeIds: [...granted, node!.id] } as never,
      YEAR
    );
    expect(value).toBeCloseTo(node!.cost * TECH_ASSET_VALUE_PER_RD_ANCHOR, 6);
  });

  it("keeps specializations from passed decades, which were choices", () => {
    const researchable = new Set(getResearchableDecades(YEAR).map((d) => d.id));
    const spec = getTreeForType("financial").find(
      (n) => !researchable.has(n.decadeId) && n.slot > 9
    );
    if (!spec) return; // tree without specializations in passed decades
    const value = computeTechAssetValueAnchor(
      { type: "financial", unlockedTechNodeIds: [spec.id] } as never,
      YEAR
    );
    expect(value).toBeGreaterThan(0);
  });

  it("returns 0 without a year or without nodes", () => {
    expect(
      computeTechAssetValueAnchor(
        { type: "financial", unlockedTechNodeIds: ["x"] } as never,
        undefined
      )
    ).toBe(0);
    expect(
      computeTechAssetValueAnchor({ type: "financial", unlockedTechNodeIds: [] } as never, YEAR)
    ).toBe(0);
  });
});

describe("technology valuations for one price pass", () => {
  it("checks company type, every ID and the year even for edited lists", () => {
    const tree = getTreeForType("financial");
    const ids = tree.map((node) => node.id);
    const financial = { type: "financial" as const, unlockedTechNodeIds: ids };
    const mining = { type: "extraction" as const, unlockedTechNodeIds: ids };
    const value = createTechAssetValuation(YEAR);
    const opening = value(financial);
    expect(opening).toBeGreaterThan(0);
    expect(value({ ...financial, unlockedTechNodeIds: ids.slice() })).toBe(opening);
    expect(value(mining)).toBe(computeTechAssetValueAnchor(mining, YEAR));
    expect(createTechAssetValuation(undefined)(financial)).toBe(0);
    expect(createTechAssetValuation(2025)(financial)).toBe(
      computeTechAssetValueAnchor(financial, 2025)
    );
    const choice = tree.findIndex((node) => node.slot > 9 && node.cost > 0);
    expect(choice).toBeGreaterThanOrEqual(0);
    ids[choice] = ids[0];
    expect(value(financial)).toBe(computeTechAssetValueAnchor(financial, YEAR));
    expect(value(financial)).not.toBe(opening);
  });
});
