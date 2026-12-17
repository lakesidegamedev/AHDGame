import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { getLaw } from "@/lib/politicalLegislation/catalog";
import { NATIONAL_PLEDGE_CATALOG } from "./nationalPledges";
import { manifestoCampaignId } from "./campaignId";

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
