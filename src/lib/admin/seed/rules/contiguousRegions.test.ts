import { describe, expect, it } from "vitest";
import { selectContiguousRegions } from "./contiguousRegions";

describe("selectContiguousRegions", () => {
  const graph: Record<string, string[]> = {
    A: ["B", "C"],
    B: ["A", "D"],
    C: ["A", "E"],
    D: ["B", "F"],
    E: ["C"],
    F: ["D"],
    ISLAND: [],
  };
  const adjacency = (_countryId: string, stateId: string) => graph[stateId] ?? [];

  it("expands contiguously via BFS in caller priority order up to targetCount", () => {
    const cluster = selectContiguousRegions({
      countryId: "US",
      startStateId: "A",
      targetCount: 4,
      allowedRegionIds: ["A", "C", "B", "D", "E", "F", "ISLAND"],
      adjacency,
    });
    expect(cluster).toEqual(["A", "C", "B", "E"]);
  });

  it("backfills from remaining allowed regions when a component is smaller than targetCount", () => {
    const cluster = selectContiguousRegions({
      countryId: "US",
      startStateId: "ISLAND",
      targetCount: 3,
      allowedRegionIds: ["ISLAND", "A", "B", "C"],
      adjacency,
    });
    expect(cluster).toEqual(["ISLAND", "A", "B"]);
  });

  it("caps at allowedRegionIds length and never duplicates regions", () => {
    const cluster = selectContiguousRegions({
      countryId: "US",
      startStateId: "A",
      targetCount: 6,
      allowedRegionIds: ["A", "B", "D"],
      adjacency,
    });
    expect(cluster).toEqual(["A", "B", "D"]);
  });

  it("works against the real US adjacency map", () => {
    const cluster = selectContiguousRegions({
      countryId: "US",
      startStateId: "TX",
      targetCount: 6,
      allowedRegionIds: ["TX", "CA", "NY", "FL", "LA", "OK", "NM", "AR", "CO", "KS"],
    });
    expect(cluster).toHaveLength(6);
    expect(cluster[0]).toBe("TX");
    expect(new Set(cluster).size).toBe(6);
    // All contiguous neighbors of TX in allowed set should come before disconnected CA/NY/FL.
    expect(cluster.slice(1, 5).sort()).toEqual(["AR", "LA", "NM", "OK"]);
  });
});
