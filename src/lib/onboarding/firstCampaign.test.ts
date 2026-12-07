import { describe, expect, it } from "vitest";
import { FIRST_CAMPAIGN_CAMPAIGN_GOAL, buildFirstCampaignChain } from "./firstCampaign";

const base = {
  hasFiled: false,
  campaigns: 0,
  fundraisers: 0,
  advertisements: 0,
  electionCompleted: false,
  won: false,
};

describe("first campaign chain", () => {
  it("starts with filing and completes only after the required steps", () => {
    const start = buildFirstCampaignChain(base);
    expect(start.steps[0]).toMatchObject({ id: "file", done: false });
    expect(start.completed).toBe(0);

    const done = buildFirstCampaignChain({
      ...base,
      hasFiled: true,
      campaigns: FIRST_CAMPAIGN_CAMPAIGN_GOAL,
      fundraisers: 1,
      advertisements: 1,
      electionCompleted: true,
    });
    expect(done.allComplete).toBe(true);
    expect(done.completed).toBe(5);
  });

  it("keeps the win optional so a losing run still finishes the chain", () => {
    const lost = buildFirstCampaignChain({
      ...base,
      hasFiled: true,
      campaigns: FIRST_CAMPAIGN_CAMPAIGN_GOAL,
      fundraisers: 1,
      advertisements: 1,
      electionCompleted: true,
      won: false,
    });
    expect(lost.allComplete).toBe(true);
    expect(lost.steps.find((s) => s.id === "win")?.done).toBe(false);
  });
});
