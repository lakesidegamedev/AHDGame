/**
 * SEED INDEPENDENCE — DO NOT DERIVE FROM ANOTHER ERA.
 * Each era seed is self-contained. This file MUST NOT import and transform
 * another era's seed data (e.g. the 2019/1991 registration builders). All values
 * are projected independently for January 2027 from the latest registration
 * observations. Changing another era's seed must never alter 2027.
 */

/**
 * US party registration + organization seed for the 2027-default preset,
 * projected from 2024 registration trends and adjusted for the 2026 midterms.
 *
 * Shifts vs 2023: modest Dem org/reg rebound in Midwest, Sun Belt, and 2026
 * Senate/governor battlegrounds; FL remains R-leaning; TX narrows slightly.
 */

import type { StateRegistrationSeed } from "@/lib/seeds/registration/registrationLanes";

// 2027 US lane templates (post-2026 midterm adjustment).

const US_LANES_2027 = {
  strongD: {
    parties: [
      { abbr: "DEM", org: 36, reg: 49 },
      { abbr: "REP", org: 21, reg: 25 },
    ],
    independent: 17,
    unregistered: 9,
    unaffiliatedOrg: 43,
  },
  solidD: {
    parties: [
      { abbr: "DEM", org: 34, reg: 45 },
      { abbr: "REP", org: 23, reg: 30 },
    ],
    independent: 17,
    unregistered: 8,
    unaffiliatedOrg: 43,
  },
  leanD: {
    parties: [
      { abbr: "DEM", org: 32, reg: 41 },
      { abbr: "REP", org: 25, reg: 33 },
    ],
    independent: 18,
    unregistered: 8,
    unaffiliatedOrg: 43,
  },
  competitiveD: {
    parties: [
      { abbr: "DEM", org: 30, reg: 38 },
      { abbr: "REP", org: 27, reg: 35 },
    ],
    independent: 19,
    unregistered: 8,
    unaffiliatedOrg: 43,
  },
  competitiveR: {
    parties: [
      { abbr: "DEM", org: 28, reg: 35 },
      { abbr: "REP", org: 29, reg: 38 },
    ],
    independent: 19,
    unregistered: 8,
    unaffiliatedOrg: 43,
  },
  leanR: {
    parties: [
      { abbr: "DEM", org: 26, reg: 33 },
      { abbr: "REP", org: 31, reg: 40 },
    ],
    independent: 18,
    unregistered: 9,
    unaffiliatedOrg: 43,
  },
  solidR: {
    parties: [
      { abbr: "DEM", org: 23, reg: 30 },
      { abbr: "REP", org: 34, reg: 44 },
    ],
    independent: 17,
    unregistered: 9,
    unaffiliatedOrg: 43,
  },
  strongR: {
    parties: [
      { abbr: "DEM", org: 21, reg: 26 },
      { abbr: "REP", org: 37, reg: 50 },
    ],
    independent: 16,
    unregistered: 8,
    unaffiliatedOrg: 42,
  },
} as const;

// Lane assignments reflecting post-2026 midterm competitiveness.
const US_ASSIGNMENTS_2027: Record<keyof typeof US_LANES_2027, string[]> = {
  strongD: ["CA", "HI", "MD", "MA", "NY", "VT"],
  solidD: ["CO", "CT", "DE", "IL", "ME", "NJ", "RI", "VA", "WA"],
  leanD: ["MN", "NM", "NH", "OR"],
  competitiveD: ["MI", "NC", "NV", "PA", "WI"],
  competitiveR: ["IA", "OH"],
  leanR: ["KS", "SC"],
  solidR: ["IN", "MO", "NE"],
  strongR: ["AL", "AR", "ID", "KY", "LA", "MS", "ND", "OK", "SD", "TN", "WV", "WY"],
};

// Per-state overrides for jurisdictions with notable modern registration
// characteristics that diverge from their lane template.
const US_OVERRIDES_2027: Record<string, Omit<StateRegistrationSeed, "countryId" | "stateId">> = {
  // DC: 2020 Biden 92.2% / Trump 5.4%; remains the most Democratic jurisdiction.
  DC: {
    parties: [
      { abbr: "DEM", org: 43, reg: 76 },
      { abbr: "REP", org: 7, reg: 7 },
    ],
    independent: 9,
    unregistered: 8,
    unaffiliatedOrg: 50,
  },
  // AK: Large unaffiliated bloc; modest Dem narrowing post-2026.
  AK: {
    parties: [
      { abbr: "DEM", org: 21, reg: 29 },
      { abbr: "REP", org: 27, reg: 36 },
    ],
    independent: 24,
    unregistered: 11,
    unaffiliatedOrg: 52,
  },
  // UT: Large unaffiliated pool; strong LDS community drives independent lean.
  UT: {
    parties: [
      { abbr: "DEM", org: 16, reg: 21 },
      { abbr: "REP", org: 31, reg: 42 },
    ],
    independent: 26,
    unregistered: 11,
    unaffiliatedOrg: 53,
  },
  // FL: Republicans maintain clear registration and org lead.
  FL: {
    parties: [
      { abbr: "DEM", org: 26, reg: 29 },
      { abbr: "REP", org: 32, reg: 41 },
    ],
    independent: 21,
    unregistered: 9,
    unaffiliatedOrg: 42,
  },
  // TX: No-party-registration state; narrowed post-2026 Senate and governor flips.
  TX: {
    parties: [
      { abbr: "DEM", org: 28, reg: 36 },
      { abbr: "REP", org: 30, reg: 40 },
    ],
    independent: 16,
    unregistered: 8,
    unaffiliatedOrg: 42,
  },
  // GA: Battleground; slight Dem org edge after 2026 wins.
  GA: {
    parties: [
      { abbr: "DEM", org: 30, reg: 38 },
      { abbr: "REP", org: 28, reg: 37 },
    ],
    independent: 17,
    unregistered: 8,
    unaffiliatedOrg: 42,
  },
  // AZ: Large independent bloc; slight Dem edge post-2026.
  AZ: {
    parties: [
      { abbr: "DEM", org: 29, reg: 36 },
      { abbr: "REP", org: 28, reg: 35 },
    ],
    independent: 21,
    unregistered: 8,
    unaffiliatedOrg: 43,
  },
  // MT: Remains solidR with modest Dem ground-game rebound.
  MT: {
    parties: [
      { abbr: "DEM", org: 24, reg: 31 },
      { abbr: "REP", org: 33, reg: 43 },
    ],
    independent: 17,
    unregistered: 9,
    unaffiliatedOrg: 43,
  },
};

function buildUSSeeds2027(): StateRegistrationSeed[] {
  const seeds: StateRegistrationSeed[] = [];

  for (const [lane, states] of Object.entries(US_ASSIGNMENTS_2027) as Array<
    [keyof typeof US_LANES_2027, string[]]
  >) {
    const template = US_LANES_2027[lane];
    for (const stateId of states) {
      const override = US_OVERRIDES_2027[stateId];
      seeds.push({
        countryId: "US",
        stateId,
        parties: (override ?? template).parties.map((p) => ({ ...p })),
        independent: (override ?? template).independent,
        unregistered: (override ?? template).unregistered,
        unaffiliatedOrg: (override ?? template).unaffiliatedOrg,
      });
    }
  }

  // Add override-only states not covered by any lane assignment.
  for (const [stateId, override] of Object.entries(US_OVERRIDES_2027)) {
    if (seeds.some((s) => s.stateId === stateId)) continue;
    seeds.push({
      countryId: "US",
      stateId,
      parties: override.parties.map((p) => ({ ...p })),
      independent: override.independent,
      unregistered: override.unregistered,
      unaffiliatedOrg: override.unaffiliatedOrg,
    });
  }

  return seeds;
}

/**
 * Returns the US 2027-default registration / org seed bundle.
 * US-only: non-US countries fall back to their existing era data.
 */
export function build2027RegistrationSeeds(): StateRegistrationSeed[] {
  return buildUSSeeds2027();
}
