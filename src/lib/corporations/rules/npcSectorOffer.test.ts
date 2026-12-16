import { describe, expect, it } from "vitest";
import { npcSectorOffer } from "./npcSectorOffer";

describe("npcSectorOffer", () => {
  it("prices the premium off the sector and increases the acceptance chance", () => {
    expect(npcSectorOffer(1_001, 0)).toMatchObject({ priceAnchor: 1_001, acceptancePercent: 25 });
    expect(npcSectorOffer(1_001, 10)).toMatchObject({ priceAnchor: 1_102, acceptancePercent: 45 });
    expect(npcSectorOffer(1_001, 30)).toMatchObject({ priceAnchor: 1_302, acceptancePercent: 85 });
  });

  it("refuses unavailable valuations and invalid premiums", () => {
    expect(npcSectorOffer(0, 0)).toBeNull();
    expect(npcSectorOffer(1_000, -1)).toBeNull();
    expect(npcSectorOffer(1_000, 0.1)).toBeNull();
    expect(npcSectorOffer(1_000, 31)).toBeNull();
  });
});
