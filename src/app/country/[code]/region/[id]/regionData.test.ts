import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUserWithCharacter: vi.fn() }));
vi.mock("@/lib/states/approval/getRegionalApprovalData", () => ({
  getRegionalApprovalData: vi.fn(),
}));

import { getDb } from "@/lib/mongodb";
import { getRegionalApprovalData } from "@/lib/states/approval/getRegionalApprovalData";
import {
  getElectorateProjectionParties,
  getRegionGovernmentApproval,
  getRegionOfficials,
  getRegionPartyOrg,
  invalidateRegionPartyOrgCache,
  resetRegionOfficialsCacheForTests,
} from "./regionData";

describe("getElectorateProjectionParties", () => {
  it("includes active custom parties and excludes dissolved parties and other countries", async () => {
    const countries = [
      { countryId: "CA", sequentialId: 1, name: "Built-in party", isDefault: true },
      { countryId: "CA", sequentialId: 2, name: "Custom party", isDefault: false },
      {
        countryId: "CA",
        sequentialId: 3,
        name: "Dissolved party",
        isDefault: true,
        isDefunct: true,
      },
      { countryId: "US", sequentialId: 4, name: "Foreign party", isDefault: true },
    ];
    const find = vi.fn(
      (query: { countryId: string; isDefault?: boolean; isDefunct?: { $ne: boolean } }) => ({
        project: () => ({
          sort: () => ({
            toArray: async () =>
              countries.filter(
                (party) =>
                  party.countryId === query.countryId &&
                  (query.isDefault === undefined || party.isDefault === query.isDefault) &&
                  (query.isDefunct === undefined || party.isDefunct !== query.isDefunct.$ne)
              ),
          }),
        }),
      })
    );
    const db = { collection: vi.fn().mockReturnValue({ find }) };

    const parties = await getElectorateProjectionParties(db as never, "CA");

    expect(parties.map((party) => party.name)).toEqual(["Built-in party", "Custom party"]);
  });
});

describe("getRegionPartyOrg", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("drops the cached party-Org rows for the region when invalidated after a build", async () => {
    const rows = [
      { _id: "BC_16", countryId: "CA", stateId: "BC", partyId: "16", organization: 32.4 },
    ];
    const statePartyOrgFind = vi.fn(() => ({
      toArray: vi.fn().mockResolvedValue(rows.map((row) => ({ ...row }))),
    }));
    const partyFind = vi.fn().mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { sequentialId: 16, countryId: "CA", name: "Liberal", abbreviation: "LIB" },
        ]),
    });
    const db = {
      databaseName: "region_party_org_cache_test",
      collection: vi.fn((name: string) => {
        if (name === "statePartyOrg") return { find: statePartyOrgFind };
        if (name === "politicalParties") return { find: partyFind };
        if (name === "characters") {
          return {
            find: vi.fn().mockReturnValue({
              project: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
            }),
          };
        }
        throw new Error(`Unexpected collection ${name}`);
      }),
    };
    vi.mocked(getDb).mockResolvedValue(db as never);

    const first = await getRegionPartyOrg("BC", "CA");
    expect(first[0].organization).toBe(32.4);

    rows[0].organization = 32.5;
    const stale = await getRegionPartyOrg("BC", "CA");
    expect(stale[0].organization).toBe(32.4);
    expect(statePartyOrgFind).toHaveBeenCalledTimes(1);

    invalidateRegionPartyOrgCache(db as never, "CA", "BC");
    const fresh = await getRegionPartyOrg("BC", "CA");
    expect(fresh[0].organization).toBe(32.5);
    expect(statePartyOrgFind).toHaveBeenCalledTimes(2);
  });

  it("excludes merged-away party tombstones even when legacy state rows remain", async () => {
    const statePartyOrgFind = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { _id: "SCO_1", countryId: "UK", stateId: "SCO", partyId: "1", organization: 58.5 },
        { _id: "SCO_6", countryId: "UK", stateId: "SCO", partyId: "6", organization: 6.4 },
      ]),
    });
    const partyFind = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          sequentialId: 1,
          countryId: "UK",
          name: "Labour Party",
          abbreviation: "LAB",
          color: "#dc143c",
        },
      ]),
    });
    const db = {
      collection: vi.fn((name: string) => {
        if (name === "statePartyOrg") {
          return { find: statePartyOrgFind };
        }
        if (name === "politicalParties") return { find: partyFind };
        if (name === "characters") {
          return {
            find: vi.fn().mockReturnValue({
              project: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
            }),
          };
        }
        throw new Error(`Unexpected collection ${name}`);
      }),
    };
    vi.mocked(getDb).mockResolvedValue(db as never);

    const result = await getRegionPartyOrg("SCO", "UK");

    expect(statePartyOrgFind).toHaveBeenCalledWith({ countryId: "UK", stateId: "SCO" });
    expect(partyFind).toHaveBeenCalledWith({
      sequentialId: { $in: [1, 6] },
      countryId: "UK",
      isDefunct: { $ne: true },
    });
    expect(result.map((row) => row.partyId)).toEqual(["1"]);
  });
});

describe("getRegionGovernmentApproval", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when optional approval data rejects asynchronously", async () => {
    vi.mocked(getDb).mockResolvedValue({} as never);
    vi.mocked(getRegionalApprovalData).mockRejectedValueOnce(new Error("Approval unavailable"));

    await expect(getRegionGovernmentApproval("SCO", "UK")).resolves.toBeNull();
  });

  it("preserves approval data and forwards the database, country and state", async () => {
    const db = {};
    const approvalData = { approval: 55, baseApproval: 50, modifiers: [] };
    vi.mocked(getDb).mockResolvedValue(db as never);
    vi.mocked(getRegionalApprovalData).mockResolvedValueOnce(approvalData);

    await expect(getRegionGovernmentApproval("SCO", "UK")).resolves.toBe(approvalData);
    expect(getRegionalApprovalData).toHaveBeenCalledExactlyOnceWith(db, "UK", "SCO");
  });
});

describe("getRegionOfficials", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeOfficialsDb(databaseName?: string) {
    const officialsFind = vi.fn().mockReturnValue({
      sort: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            _id: "off-1",
            countryId: "UK",
            state: "SCO",
            officeType: "governor",
            characterId: null,
            characterName: "Jane Doe",
            party: "1",
            isNPP: false,
            nppId: null,
          },
        ]),
      }),
    });
    const politicalPartiesFind = vi.fn().mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { sequentialId: 1, name: "Labour Party", abbreviation: "LAB", color: "#dc143c" },
        ]),
    });
    const emptyFind = () => ({
      project: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
    });
    return {
      databaseName,
      officialsFind,
      politicalPartiesFind,
      collection: vi.fn((name: string) => {
        if (name === "electedOfficials") return { find: officialsFind };
        if (name === "politicalParties") return { find: politicalPartiesFind };
        if (name === "characters" || name === "npps" || name === "users") {
          return { find: vi.fn(emptyFind) };
        }
        throw new Error(`Unexpected collection ${name}`);
      }),
    };
  }

  it("caches per named database and state key, uses preloaded parties on miss, and resets cleanly", async () => {
    const db = makeOfficialsDb("region_officials_cache_test");
    vi.mocked(getDb).mockResolvedValue(db as never);
    resetRegionOfficialsCacheForTests(db as never);

    const preloadedParties = [
      { sequentialId: 1, name: "Labour Party", abbreviation: "LAB", color: "#dc143c" },
    ];
    const first = await getRegionOfficials("sco", "UK", preloadedParties as never);
    const second = await getRegionOfficials("SCO", "UK");

    expect(first).toHaveLength(1);
    expect(first[0].partyAbbreviation).toBe("LAB");
    expect(second).toBe(first);
    expect(db.officialsFind).toHaveBeenCalledTimes(1);
    expect(db.politicalPartiesFind).not.toHaveBeenCalled();

    resetRegionOfficialsCacheForTests(db as never);
    const third = await getRegionOfficials("SCO", "UK");
    expect(third).not.toBe(first);
    expect(db.officialsFind).toHaveBeenCalledTimes(2);
    expect(db.politicalPartiesFind).toHaveBeenCalledTimes(1);
  });

  it("skips caching when databaseName is empty", async () => {
    const db = makeOfficialsDb("");
    vi.mocked(getDb).mockResolvedValue(db as never);

    await getRegionOfficials("SCO", "UK");
    await getRegionOfficials("SCO", "UK");

    expect(db.officialsFind).toHaveBeenCalledTimes(2);
  });
});
