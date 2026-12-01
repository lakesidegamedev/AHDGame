import { describe, expect, it } from "vitest";
import {
  prepareBondAssumptionCandidate,
  type BondAssumptionObservation,
} from "./bondAssumptionSnapshot";

const currency = {
  countryPresent: true,
  country: "USA",
  currencyPresent: false,
  currency: null,
  resolvedCurrency: "USD",
};
function observation(): BondAssumptionObservation {
  return {
    worldEpochId: "epoch",
    turn: 8,
    offerId: "offer",
    targetId: "target",
    buyerId: "buyer",
    issuerCurrency: currency,
    issuerFundingLeaseKey: null,
    bankFundingLeaseKeys: [],
    unresolvedSettlementKeys: [],
    pendingUnderwritingBondIds: [],
    pendingHolderBondIds: [],
    bonds: [
      {
        bondId: "bond",
        issuerId: "target",
        denomination: currency,
        principal: 1000,
        couponRate: 4,
        issuedAtTurn: 1,
        maturityTurn: 11,
        maturityTurns: 10,
        unsoldUnits: 1,
        buyerHeldUnits: 1,
      },
    ],
  };
}

describe("bond assumption candidate", () => {
  it("captures terms and raw currency presence without changing the observation", () => {
    const source = observation();
    const result = prepareBondAssumptionCandidate(source);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    source.bonds[0].denomination.country = "UK";
    expect(result.candidate.bonds[0].denomination.country).toBe("USA");
    expect(result.candidate.issuerCurrency.currencyPresent).toBe(false);
  });
  it.each([
    { issuerFundingLeaseKey: "lease" },
    { bankFundingLeaseKeys: ["lease"] },
    { unresolvedSettlementKeys: ["journal"] },
    { pendingUnderwritingBondIds: ["bond"] },
    { pendingHolderBondIds: ["bond"] },
  ])("rejects unresolved claims: %o", (patch) => {
    expect(prepareBondAssumptionCandidate({ ...observation(), ...patch }).ok).toBe(false);
  });
  it("rejects changed issuer and duplicate bonds", () => {
    const source = observation();
    source.bonds[0].issuerId = "other";
    expect(prepareBondAssumptionCandidate(source).ok).toBe(false);
    const duplicate = observation();
    duplicate.bonds.push({ ...duplicate.bonds[0] });
    expect(prepareBondAssumptionCandidate(duplicate).ok).toBe(false);
  });
});
