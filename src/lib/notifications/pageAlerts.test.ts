import { describe, expect, it } from "vitest";
import { pageAlertDestination } from "./pageAlerts";

const active = { country: "UK", corporation: { id: "owner", pathId: "42" } };

describe("destination page alerts", () => {
  it("badges the country's Parliament and links a whip to its actual bill", () => {
    expect(
      pageAlertDestination(
        { type: "party_whip_issued", metadata: { targetType: "bill", targetId: "vote" } },
        active
      )
    ).toEqual({ page: "/country/uk/legislature", href: "/congress/bills/vote" });
  });

  it("puts the president's decision on the executive page", () => {
    expect(
      pageAlertDestination(
        { type: "bill_enrolled", metadata: { billId: "desk", action: "sign_or_veto" } },
        { country: "US" }
      )
    ).toEqual({ page: "/country/us/executive", href: "/congress/bills/desk" });
  });

  it("places the alert on the defender's company and opens the affected sector", () => {
    const alert = {
      type: "corp_sector_attacked" as const,
      metadata: { defenderCorporationId: "owner", sectorId: "sector" },
    };
    expect(pageAlertDestination(alert, active)).toEqual({
      page: "/corporation/42",
      href: "/corporation/owner/sector/sector",
    });
    expect(pageAlertDestination(alert, { country: "UK" })).toBeNull();
  });

  it("routes an open party ballot but skips election results and routine income", () => {
    expect(
      pageAlertDestination(
        { type: "national_leadership_election_opened", metadata: { partyId: "3" } },
        active
      )?.page
    ).toBe("/country/uk/parties/3");
    expect(pageAlertDestination({ type: "national_leadership_elected" }, active)).toBeNull();
    expect(pageAlertDestination({ type: "resource_income" }, active)).toBeNull();
  });

  it("limits executive badges to identifiable system alerts", () => {
    expect(
      pageAlertDestination(
        { type: "system", metadata: { type: "executive_announcement", countryId: "US" } },
        active
      )?.page
    ).toBe("/country/us/executive");
    expect(
      pageAlertDestination({ type: "system", metadata: { href: "https://other.invalid" } }, active)
    ).toBeNull();
  });
});
