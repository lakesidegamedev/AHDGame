import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { resolveElectionManifestoMultipliers } from "@/lib/countries/uk/manifesto/electionManifestoResolver";
import { NATIONAL_PLEDGE_CATALOG } from "./nationalPledges";
import { governingManifestoRecordForTurn, loadGoverningManifestoRecord } from "./deliveryRecord";

const leader = new ObjectId();
const last = { _id: new ObjectId(), electionType: "president", endTurn: 100 };
const pledges = NATIONAL_PLEDGE_CATALOG.filter((p) => p.countryId === "US").slice(0, 3);

function world() {
  const findElection = vi.fn(async (_filter: Record<string, unknown>) => last);
  const db = {
    collection: (name: string) => {
      if (name === "governmentApprovals")
        return { findOne: async () => ({ headOfGovernmentKey: String(leader) }) };
      if (name === "characters") return { findOne: async () => ({ party: "2" }) };
      if (name === "elections") return { findOne: findElection };
      if (name === "statePolicies") return { find: () => ({ toArray: async () => [] }) };
      if (name === "manifestos")
        return {
          findOne: async () => ({
            lockedAt: new Date(),
            pledges: pledges.map(({ id }) => ({ catalogEntryId: id })),
          }),
          // No party has filed for the election being counted.
          find: () => ({ toArray: async () => [], sort: () => ({ toArray: async () => [] }) }),
        };
      throw new Error(`unexpected collection ${name}`);
    },
  } as unknown as Db;
  return { db, findElection };
}

describe("governing party pledge record", () => {
  it("counts what the party in office has not delivered", async () => {
    const { db, findElection } = world();
    const record = await loadGoverningManifestoRecord(db, "US", 299);
    expect(record).toMatchObject({ party: "2", electedTurn: 100 });
    expect(record?.delivery).toMatchObject({ total: 3, broken: 3 });
    expect(findElection.mock.calls[0][0]).toMatchObject({ endTurn: { $lte: 299 } });
  });

  it("reads once per turn however many races are counted", async () => {
    const { db, findElection } = world();
    await Promise.all(
      Array.from({ length: 5 }, () => governingManifestoRecordForTurn(db, "US", 299, 300))
    );
    expect(findElection).toHaveBeenCalledTimes(1);
    await governingManifestoRecordForTurn(db, "US", 299, 301);
    expect(findElection).toHaveBeenCalledTimes(2);
  });

  it("penalizes broken pledges even when the party files no new manifesto", async () => {
    const { db } = world();
    const multipliers = await resolveElectionManifestoMultipliers(db, {
      countryId: "US",
      electionId: new ObjectId(),
      election: { _id: new ObjectId(), electionType: "president", endTurn: 300 } as never,
      isGeneralElection: true,
      groups: [{ id: "nat_0", economicLean: 0, socialLean: 0 }],
      priorDeliveryByParty: { "2": { total: 3, broken: 3 } },
    });
    expect(multipliers).toEqual({ "2": { nat_0: 0.92 } });
  });
});
