import { describe, expect, it, vi } from "vitest";
import { loadGroupNationalShares } from "./groupNationalShares";

vi.mock("@/lib/db/repositories/corporations", () => ({
  corporationsCollection: () => ({
    find: () => ({ toArray: async () => [{ _id: "parent" }, { _id: "sub" }, { _id: "rival" }] }),
  }),
}));
vi.mock("@/lib/db/repositories/states", () => ({
  statesCollection: () => ({
    find: () => ({ toArray: async () => [{ _id: "TX", countryId: "US" }] }),
  }),
}));
vi.mock("@/lib/corporations/groups/controlGroups", () => ({
  controlGroupRootByCorpId: () =>
    new Map([
      ["parent", "parent"],
      ["sub", "parent"],
      ["rival", "rival"],
    ]),
}));
vi.mock("@/lib/corporations/marketShare", () => ({
  fetchCorporationNationalSectorSharesByCountry: async (
    _db: unknown,
    input: { corporationId: string }
  ) => new Map([["US", { parent: 30, sub: 25, rival: 45 }[input.corporationId] ?? 0]]),
}));

describe("loadGroupNationalShares", () => {
  type Args = Parameters<typeof loadGroupNationalShares>;

  it("adds subsidiaries to the parent share and leaves rivals out", async () => {
    const shares = await loadGroupNationalShares(
      {} as Args[0],
      "parent" as unknown as Args[1],
      [{ _id: "s1", stateId: "TX", sectorType: "tech" }] as unknown as Args[2]
    );
    expect(shares.get("s1")).toBe(55);
  });
});
