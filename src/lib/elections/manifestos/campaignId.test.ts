import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { getLaw } from "@/lib/politicalLegislation/catalog";
import { NATIONAL_PLEDGE_CATALOG } from "./nationalPledges";
import { loadNationalManifestoLeads, manifestoCampaignId } from "./campaignId";

describe("shared manifesto campaigns", () => {
  const election = { _id: new ObjectId(), electionType: "caCommons", endTurn: 120 };

  it("gives Canadian regions one manifesto per general campaign", () => {
    const campaign = manifestoCampaignId("CA", election);
    expect(campaign?.equals(manifestoCampaignId("CA", { ...election, _id: new ObjectId() }))).toBe(
      true
    );
    expect(campaign?.equals(manifestoCampaignId("CA", { ...election, endTurn: 240 }))).toBe(false);
    expect(
      campaign?.equals(manifestoCampaignId("CA", { ...election, electionType: "snap_caCommons" }))
    ).toBe(false);
    expect(
      manifestoCampaignId("CA", { ...election, electionType: "special_caCommons" })
    ).toBeNull();
    expect(
      manifestoCampaignId("CA", { ...election, electionType: "provincialLegislature" })
    ).toBeNull();
  });

  it("finds the same Canadian lead when constituencies resolve in separate batches", async () => {
    const first = { ...election, countryId: "CA" as const };
    const second = { ...first, _id: new ObjectId() };
    const find = vi.fn().mockReturnValue({ toArray: async () => [first, second] });
    const db = { collection: () => ({ find }) } as unknown as Db;
    const lead = await loadNationalManifestoLeads(db, [second]);

    expect(find).toHaveBeenCalledExactlyOnceWith(
      {
        $or: [{ countryId: "CA", electionType: "caCommons", endTurn: 120 }],
        status: { $ne: "cancelled" },
      },
      expect.objectContaining({ sort: { _id: 1 } })
    );
    expect(lead.get(String(manifestoCampaignId("CA", second)))).toBe(String(first._id));
  });

  it("keeps presidential races on their own election id", () => {
    expect(manifestoCampaignId("US", { ...election, electionType: "president" })).toEqual(
      election._id
    );
    expect(manifestoCampaignId("US", { ...election, electionType: "senate" })).toBeNull();
  });

  it("targets a real national policy above baseline for each US and Canadian pledge", () => {
    for (const { id, targets } of NATIONAL_PLEDGE_CATALOG) {
      for (const target of targets) {
        const law = getLaw(target.legislationTypeId);
        expect(law, id).toBeTruthy();
        expect(law?.allowedScope, id).not.toBe("regional");
        const baseline = law && "baselineLevel" in law ? law.baselineLevel : 0;
        expect(target.policyOptionLevel, id).toBeGreaterThan(baseline ?? 0);
      }
    }
  });
});
