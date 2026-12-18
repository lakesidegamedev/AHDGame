import { describe, expect, it } from "vitest";
import {
  billStatusLabel,
  countryLabel,
  entityHref,
  groupInitials,
  ledgerTypeLabel,
  officeTypeLabel,
  policyAreaLabel,
  politicalGroupKindLabel,
  recipientCategoryLabel,
  swayDirectionLabel,
  swayModeLabel,
  swayStatusLabel,
} from "./labels";

describe("PAC display labels", () => {
  it("turns group kinds and policy areas into readable labels", () => {
    expect(politicalGroupKindLabel("player")).toBe("Member-founded group");
    expect(politicalGroupKindLabel("established")).toBe("Established PAC");
    expect(politicalGroupKindLabel("party")).toBe("Party PAC");
    expect(politicalGroupKindLabel("union")).toBe("Union PAC");
    expect(policyAreaLabel("gun_rights")).toBe("Gun rights");
    expect(policyAreaLabel("chemical_industries")).toBe("Chemical Industries");
    expect(policyAreaLabel("labour")).toBe("Labor");
    expect(policyAreaLabel("civil_rights")).toBe("Civil rights");
    expect(countryLabel("US")).toBe("United States");
  });

  it("turns bill, office, lobby, and ledger codes into readable labels", () => {
    expect(billStatusLabel("active_both")).toBe("Both chambers voting");
    expect(officeTypeLabel("house")).toBe("House");
    expect(swayDirectionLabel("against")).toBe("Vote against");
    expect(swayModeLabel("conditional")).toBe("Paid on vote");
    expect(swayStatusLabel("refunded")).toBe("Refunded");
    expect(ledgerTypeLabel("npp_affiliate_income")).toBe("Aligned company support");
    expect(recipientCategoryLabel("ad_support")).toBe("Support ads");
    expect(recipientCategoryLabel("ad_oppose")).toBe("Oppose ads");
    expect(recipientCategoryLabel("lobbying")).toBe("Bill lobbying");
    expect(recipientCategoryLabel("payout")).toBe("Member payout");
  });

  it("builds profile and bill links for entities", () => {
    expect(entityHref("character", "abc")).toBe("/character/abc");
    expect(entityHref("corporation", "corp")).toBe("/corporation/corp");
    expect(entityHref("npp", "7")).toBe("/politicians/npp/7");
    expect(entityHref("bill", "b1")).toBe("/congress/bills/b1");
    expect(entityHref("candidate", "c1")).toBeNull();
  });

  it("derives short group initials without filler words", () => {
    expect(groupInitials("Liberty Firearms Association")).toBe("LF");
    expect(groupInitials("The National Business Council")).toBe("NB");
    expect(groupInitials("Farmers")).toBe("FA");
  });
});
