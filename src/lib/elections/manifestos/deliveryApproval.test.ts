import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { NATIONAL_PLEDGE_CATALOG } from "./nationalPledges";
import { supportsManifestos, manifestoElectionTypes } from "./campaigns";
import { manifestoDeliveryApproval } from "./deliveryApproval";
import { brokenPledgeElectionMultiplier } from "@/lib/countries/uk/manifesto/manifestoPopularity";

const president = new ObjectId();
const election = { _id: new ObjectId(), electionType: "president", endTurn: 100 };
const selected = NATIONAL_PLEDGE_CATALOG.filter(({ countryId }) => countryId === "US").slice(0, 3);

function approvalWorld(level: number, locked = true) {
  const policies = selected.flatMap(({ targets }) =>
    targets.map(({ legislationTypeId }) => ({ legislationTypeId, policyOptionIndex: level }))
  );
  return {
    collection: vi.fn((name: string) => {
      if (name === "characters") return { findOne: async () => ({ party: "2" }) };
      if (name === "elections") return { findOne: async () => election };
      if (name === "manifestos") {
        return {
          findOne: async () => ({
            lockedAt: locked ? new Date() : null,
            pledges: selected.map(({ id }) => ({ catalogEntryId: id })),
          }),
        };
      }
      if (name === "statePolicies") return { find: () => ({ toArray: async () => policies }) };
      throw new Error(`unexpected collection ${name}`);
    }),
  } as unknown as Db;
}

describe("national manifesto delivery", () => {
  it("ramps a bounded and reversible approval adjustment", async () => {
    expect(
      await manifestoDeliveryApproval(approvalWorld(4), "US", 100, String(president))
    ).toBeNull();
    expect(
      await manifestoDeliveryApproval(approvalWorld(4), "US", 148, String(president))
    ).toMatchObject({
      effect: 1.3,
      detail: "3 of 3 manifesto pledges are in force.",
    });
    expect(
      await manifestoDeliveryApproval(approvalWorld(4), "US", 200, String(president))
    ).toMatchObject({ effect: 2.5 });
    expect(
      await manifestoDeliveryApproval(approvalWorld(0), "US", 200, String(president))
    ).toMatchObject({ effect: -2.5 });
  });

  it("ignores an unpublished draft", async () => {
    expect(
      await manifestoDeliveryApproval(approvalWorld(4, false), "US", 200, String(president))
    ).toBeNull();
  });

  it("enrolls DE and JP with shared primary pledge catalogs and penalizes broken pledges next cycle", () => {
    expect(supportsManifestos("DE")).toBe(true);
    expect(manifestoElectionTypes("DE")).toEqual(["bundestag", "snap_bundestag"]);
    expect(supportsManifestos("JP")).toBe(true);
    expect(manifestoElectionTypes("JP")).toEqual(["shugiin", "snap_shugiin"]);
    expect(NATIONAL_PLEDGE_CATALOG.filter((p) => p.countryId === "DE")).toHaveLength(6);
    expect(NATIONAL_PLEDGE_CATALOG.filter((p) => p.countryId === "JP")).toHaveLength(6);

    expect(brokenPledgeElectionMultiplier(undefined)).toBe(1);
    expect(brokenPledgeElectionMultiplier({ total: 3, broken: 0 })).toBe(1);
    expect(brokenPledgeElectionMultiplier({ total: 3, broken: 3 })).toBe(0.92);
    expect(brokenPledgeElectionMultiplier({ total: 4, broken: 1 })).toBe(0.98);
  });
});
