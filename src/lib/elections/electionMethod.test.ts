import { describe, it, expect } from "vitest";
import {
  POSITION_BY_ELECTION_TYPE,
  positionForElectionType,
  isMultiSeatMethod,
  isListTierMethod,
  getElectionMethod,
} from "./electionMethod";
import {
  COUNTRY_ORDER,
  getCountryConfig,
  getExecutiveFormationForCountry,
  type CountryId,
} from "@/lib/constants/countries";
import { MULTI_SEAT_TYPES, ELECTION_TYPE_LABEL_MAP } from "@/lib/utils/electionLabels";

describe("positionForElectionType", () => {
  it("maps lower-chamber types (incl. snap variants)", () => {
    for (const t of [
      "house",
      "commons",
      "snap_commons",
      "bundestag",
      "snap_bundestag",
      "shugiin",
      "snap_shugiin",
      "npcDelegate",
      "dail",
      "supremeSoviet",
    ]) {
      expect(positionForElectionType(t)).toBe("lowerChamber");
    }
  });

  it("counts every national chamber race as a multi-seat race", () => {
    const chambers = Object.entries(POSITION_BY_ELECTION_TYPE)
      .filter(([, position]) => position === "lowerChamber" || position === "upperChamber")
      .map(([type]) => type)
      // US Senate classes elect one senator a state; larger senates pass a seat total.
      .filter((type) => type !== "senate");
    expect(chambers).toContain("dumaDeputy");
    expect(chambers).toContain("radaDeputy");
    expect(chambers.filter((type) => !MULTI_SEAT_TYPES.has(type))).toEqual([]);
  });

  it("maps upper-chamber types", () => {
    for (const t of ["senate", "senat", "sangiin", "seanad"]) {
      expect(positionForElectionType(t)).toBe("upperChamber");
    }
  });

  it("maps sub-national chambers and executives", () => {
    for (const t of [
      "stateSenate",
      "regionalCouncil",
      "landtag",
      "landAssembly",
      "peoplesCongress",
      "localCouncil",
    ]) {
      expect(positionForElectionType(t)).toBe("subNationalChamber");
    }
    for (const t of ["governor", "ministerPresident"]) {
      expect(positionForElectionType(t)).toBe("subNationalExecutive");
    }
  });

  it("maps executives", () => {
    expect(positionForElectionType("primeMinister")).toBe("headOfGovernment");
    expect(positionForElectionType("chancellor")).toBe("headOfGovernment");
    expect(positionForElectionType("president")).toBe("headOfState");
    expect(positionForElectionType("uachtaran")).toBe("headOfState");
  });

  it("returns undefined for unknown types", () => {
    expect(positionForElectionType("nonexistent")).toBeUndefined();
  });
});

describe("isMultiSeatMethod", () => {
  it("is true only for PR/AMS methods", () => {
    expect(isMultiSeatMethod("pr_hareQuota")).toBe(true);
    expect(isMultiSeatMethod("pr_sainteLague")).toBe(true);
    expect(isMultiSeatMethod("ams")).toBe(true);
    expect(isMultiSeatMethod("fptp")).toBe(false);
    expect(isMultiSeatMethod("electoralCollege")).toBe(false);
    expect(isMultiSeatMethod("parliamentary")).toBe(false);
    expect(isMultiSeatMethod("ceremonial")).toBe(false);
  });
});

describe("isListTierMethod", () => {
  it("is true only for AMS (separate party-list tier)", () => {
    expect(isListTierMethod("ams")).toBe(true);
    expect(isListTierMethod("pr_sainteLague")).toBe(false);
    expect(isListTierMethod("pr_hareQuota")).toBe(false);
    expect(isListTierMethod("fptp")).toBe(false);
    expect(isListTierMethod(undefined)).toBe(false);
  });
});

// (country, electionType) -> expected method. Replicates current resolution
// for every playable-country race. Behavior-accurate snapshot: if a value here
// changes, resolution behavior changed.
const INVENTORY: [CountryId, string, string][] = [
  ["US", "house", "fptp"],
  ["US", "senate", "fptp"],
  ["US", "stateSenate", "pr_hareQuota"],
  ["US", "governor", "fptp"],
  ["US", "president", "electoralCollege"],
  ["UK", "commons", "fptp"],
  ["UK", "snap_commons", "fptp"],
  ["UK", "regionalCouncil", "pr_hareQuota"],
  ["UK", "primeMinister", "parliamentary"],
  ["DE", "bundestag", "ams"],
  ["DE", "snap_bundestag", "ams"],
  ["DE", "landtag", "pr_sainteLague"],
  ["DE", "ministerPresident", "fptp"],
  ["DE", "chancellor", "parliamentary"],
  ["JP", "shugiin", "pr_hareQuota"],
  ["JP", "snap_shugiin", "pr_hareQuota"],
  ["JP", "sangiin", "pr_hareQuota"],
  ["JP", "regionalCouncil", "pr_hareQuota"],
  ["JP", "primeMinister", "parliamentary"],
  ["CN", "npcDelegate", "pr_hareQuota"],
  ["CN", "peoplesCongress", "pr_hareQuota"],
  ["DD", "landAssembly", "pr_hareQuota"],
  ["DD", "governor", "fptp"],
  ["IE", "dail", "pr_hareQuota"],
  ["IE", "seanad", "pr_hareQuota"],
  ["IE", "localCouncil", "pr_hareQuota"],
  ["IE", "uachtaran", "fptp"],
  ["IE", "primeMinister", "parliamentary"],
  // Beta parliamentary lower chambers (#3239)
  ["FR", "assembleeNationale", "pr_hareQuota"],
  ["IT", "cameraDeputati", "pr_hareQuota"],
  ["ES", "congresoDiputados", "pr_hareQuota"],
  ["SE", "riksdag", "pr_hareQuota"],
  ["TR", "milletMeclisi", "pr_hareQuota"],
  ["AT", "nationalrat", "pr_hareQuota"],
  ["FI", "eduskunta", "pr_hareQuota"],
  ["GR", "vouli", "pr_hareQuota"],
  ["IT", "senato", "pr_hareQuota"],
  ["BR", "chamber", "pr_hareQuota"],
];

describe("getElectionMethod inventory (replicates current behavior)", () => {
  it.each(INVENTORY)("%s/%s -> %s", (country, type, expected) => {
    expect(getElectionMethod(country, type)).toBe(expected);
  });
});

describe("getElectionMethod is null-safe for legacy undefined countryId", () => {
  // Legacy US election docs carry countryId as undefined at runtime. The
  // resolver's Landtag/Bundestag intercepts call getElectionMethod for EVERY
  // election, so this must return undefined (intercept skips) — never throw.
  it("returns undefined instead of throwing", () => {
    expect(getElectionMethod(undefined, "house")).toBeUndefined();
    expect(getElectionMethod(null, "landtag")).toBeUndefined();
    expect(getElectionMethod("" as never, "bundestag")).toBeUndefined();
  });
});

describe("MULTI_SEAT_TYPES stays consistent with the method map", () => {
  // Macro-region FPTP lower-chamber races (US house, UK commons/snap_commons)
  // still carry multiple seats per region document in MULTI_SEAT_TYPES, matching
  // the existing RU/UKR/BLR/BAL Soviet delegation convention.
  const MACRO_REGION_FPTP_TYPES = new Set(["house", "commons", "snap_commons"]);
  it.each(INVENTORY.filter(([, type]) => !MACRO_REGION_FPTP_TYPES.has(type)))(
    "%s/%s multi-seat parity",
    (country, type) => {
      const method = getElectionMethod(country, type)!;
      expect(MULTI_SEAT_TYPES.has(type)).toBe(isMultiSeatMethod(method));
    }
  );
});

describe("headOfGovernment parliamentary <=> confidence-of-legislature formation", () => {
  it.each(COUNTRY_ORDER)("%s", (id) => {
    const hog = getCountryConfig(id).electionSystems.headOfGovernment;
    const isConfidence = getExecutiveFormationForCountry(id) === "confidence_of_legislature";
    if (hog === "parliamentary") expect(isConfidence).toBe(true);
    if (isConfidence && hog !== undefined) expect(hog).toBe("parliamentary");
  });
});

describe("every multi-seat election type maps to a position", () => {
  // MULTI_SEAT_TYPES also carries seated-office keys; those are not election types.
  const OFFICE_KEYS = new Set([
    "deputy",
    "senator",
    "member",
    "procurador",
    "sovietDeputy",
    "sejmDeputy",
    "nationsDeputy",
    "assemblyDeputy",
    "assemblyDelegate",
  ]);
  it.each([...MULTI_SEAT_TYPES].filter((type) => !OFFICE_KEYS.has(type)))(
    "%s has a position",
    (type) => {
      expect(positionForElectionType(type)).toBeDefined();
    }
  );
});

describe("every labeled election type maps to a position", () => {
  it.each(Object.keys(ELECTION_TYPE_LABEL_MAP))("%s has a position", (type) => {
    expect(positionForElectionType(type)).toBeDefined();
  });
});

describe("every configured position holds a valid method", () => {
  const VALID = new Set([
    "fptp",
    "irv",
    "twoRound",
    "pr_hareQuota",
    "pr_dhondt",
    "pr_sainteLague",
    "ams",
    "electoralCollege",
    "parliamentary",
    "ceremonial",
  ]);
  it.each(COUNTRY_ORDER)("%s", (id) => {
    for (const m of Object.values(getCountryConfig(id).electionSystems)) {
      expect(VALID.has(m as string)).toBe(true);
    }
  });
});

it("routes every1991-world ordinary Bulgarian cycle to national D'Hondt while preserving founding and other eras", () => {
  expect(getElectionMethod("BG", "nationalAssembly", "1991-default", 0)).toBe("ams");
  for (const cycle of [1, 2, 7])
    expect(getElectionMethod("BG", "nationalAssembly", "1991-default", cycle)).toBe("pr_dhondt");
  expect(getElectionMethod("BG", "nationalAssembly", "2027-default", 1)).toBe("pr_hareQuota");
  expect(isMultiSeatMethod("pr_dhondt")).toBe(true);
  expect(isListTierMethod("pr_dhondt")).toBe(false);
});

it("routes 2027 AU/FR/KR/TW/MX/IT lower chambers to their configured systems", () => {
  expect(getElectionMethod("AU", "auHouse", "2027-default")).toBe("irv");
  expect(getElectionMethod("FR", "assembleeNationale", "2027-default")).toBe("twoRound");
  expect(getElectionMethod("KR", "krNationalAssembly", "2027-default")).toBe("ams");
  expect(getElectionMethod("TW", "legislativeYuan", "2027-default")).toBe("ams");
  expect(getElectionMethod("MX", "mxDeputies", "2027-default")).toBe("ams");
  expect(getElectionMethod("IT", "cameraDeputati", "2027-default")).toBe("ams");
  expect(getElectionMethod("IT", "senato", "2027-default")).toBe("ams");
  expect(getElectionMethod("IT", "cameraDeputati", "1991-default")).toBe("pr_hareQuota");
});
