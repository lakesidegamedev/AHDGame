import { NATIONAL_NPP_IN_FLIGHT } from "./rules/nationalPartyNpp";

const activePartyBill = {
  nppSponsored: true,
  countryId: { $type: "string" },
  sponsorParty: { $type: "string" },
  status: { $in: [...NATIONAL_NPP_IN_FLIGHT] },
} as const;

/** General sponsorship and each federal funding measure have independent filing slots. */
export const NATIONAL_PARTY_NPP_INDEX = {
  key: { countryId: 1, sponsorParty: 1 },
  options: {
    name: "bills_active_party_npp_ordinary",
    unique: true,
    partialFilterExpression: { ...activePartyBill, "supplyPlan.packageId": null },
  },
} as const;

export const FEDERAL_SUPPLY_PARTY_NPP_INDEX = {
  key: {
    countryId: 1,
    sponsorParty: 1,
    "supplyPlan.periodStart": 1,
    "supplyPlan.packageId": 1,
    "supplyPlan.kind": 1,
  },
  options: {
    name: "bills_active_party_npp_federal_supply",
    unique: true,
    partialFilterExpression: { ...activePartyBill, "supplyPlan.packageId": { $type: "string" } },
  },
} as const;
