import type { SupplyPlan } from "@/lib/appropriations/rules";
import type { SupplyStatement, SupplyStatementLine } from "@/lib/appropriations/rules/statement";

export const US_APPROPRIATIONS = [
  {
    id: "agriculture",
    shortTitle: "Agriculture and FDA",
    title: "Agriculture, Rural Development, Food and Drug Administration, and Related Agencies",
  },
  {
    id: "commerce-justice-science",
    shortTitle: "Commerce, Justice and Science",
    title: "Commerce, Justice, Science, and Related Agencies",
  },
  { id: "defense", shortTitle: "Defense", title: "Defense" },
  {
    id: "energy-water",
    shortTitle: "Energy and Water",
    title: "Energy and Water Development and Related Agencies",
  },
  {
    id: "financial-services",
    shortTitle: "Financial Services and General Government",
    title: "Financial Services and General Government",
  },
  { id: "homeland-security", shortTitle: "Homeland Security", title: "Homeland Security" },
  {
    id: "interior-environment",
    shortTitle: "Interior and Environment",
    title: "Interior, Environment, and Related Agencies",
  },
  {
    id: "labor-hhs-education",
    shortTitle: "Labor, HHS and Education",
    title: "Labor, Health and Human Services, Education, and Related Agencies",
  },
  { id: "legislative-branch", shortTitle: "Legislative Branch", title: "Legislative Branch" },
  {
    id: "milcon-va",
    shortTitle: "Military Construction and Veterans Affairs",
    title: "Military Construction, Veterans Affairs, and Related Agencies",
  },
  {
    id: "state-foreign-operations",
    shortTitle: "State and Foreign Operations",
    title: "National Security, Department of State, and Related Programs",
  },
  {
    id: "transportation-hud",
    shortTitle: "Transportation and HUD",
    title: "Transportation, Housing and Urban Development, and Related Agencies",
  },
] as const;

export type USAppropriationId = (typeof US_APPROPRIATIONS)[number]["id"];

export function usesUSAppropriations(scope: { countryId: string; stateId?: string }) {
  return scope.countryId === "US" && !scope.stateId;
}

export function isUSAppropriationId(value: unknown): value is USAppropriationId {
  return US_APPROPRIATIONS.some((item) => item.id === value);
}

export function usAppropriationBillTitle(
  id: USAppropriationId,
  kind: SupplyPlan["kind"],
  periodStart: number
) {
  const item = US_APPROPRIATIONS.find((p) => p.id === id)!;
  const measure =
    kind === "omnibus"
      ? "Omnibus Appropriations Act"
      : kind === "annual"
        ? "Appropriations Act"
        : "Continuing Resolution";
  return `${item.title} ${measure} (turn ${periodStart})`;
}

export function usOmnibusBillTitle(
  kind: SupplyPlan["kind"],
  periodStart: number,
  fiscalYear?: number | null
) {
  if (kind === "continuation") {
    return fiscalYear != null
      ? `Federal Continuing Resolution (FY ${fiscalYear}, turn ${periodStart})`
      : `Federal Continuing Resolution (turn ${periodStart})`;
  }
  return fiscalYear != null
    ? `Federal Four-Year Omnibus Appropriations Act (FY ${fiscalYear}-${fiscalYear + 3})`
    : `Federal Four-Year Omnibus Appropriations Act (turn ${periodStart})`;
}

// Several different sponsoring departments share the same booked category in the legacy ledger.
const authorities: Record<USAppropriationId, readonly string[]> = {
  agriculture: [
    "agriculture",
    "agriculturalSupport",
    "foodAssistance",
    "ruralDevelopment",
    "fda",
    "economy.mobility",
    "infrastructure.utilities",
    "sec.ruralDevelopment",
    "sec.agriculturalParity",
    "L37",
    "L77",
  ],
  "commerce-justice-science": [
    "commerce",
    "justice",
    "lawEnforcement",
    "policing",
    "science",
    "research",
    "space",
    "broadband",
    "economy.productivity",
    "education.research",
    "governance.centralAuthority",
    "order.dueProcess",
    "order.communityTrust",
    "order.safety",
    "order.policeStrength",
    "order.deterrence",
    "society.integration",
    "society.demography",
    "sec.researchFoundation",
    "sec.interstateCommerce",
    "sec.civilRightsEnforcement",
    "sec.justiceAdministration",
    "sec.correctionsRehabilitation",
    "sec.investigationsExpansion",
    "L05",
    "L09",
    "L15",
    "L27",
    "L34",
    "L35",
    "L40",
    "L42",
    "L46",
    "L50",
    "L56",
    "L59",
    "L60",
    "L61",
    "L62",
    "L66",
    "L72",
    "L73",
    "L78",
    "L86",
    "L92",
  ],
  defense: [
    "defense",
    "defence",
    "military",
    "intelligence",
    "nationalDefense",
    "defense.security",
    "defense.defenseIndustry",
    "defense.armedForces",
    "defense.projection",
    "sec.reserveForces",
    "sec.strategicStockpiles",
    "L48",
    "L53",
    "L87",
    "L88",
  ],
  "energy-water": [
    "energy",
    "scienceAndEnergy",
    "atomicEnergy",
    "waterDevelopment",
    "environment.energySecurity",
    "environment.affordability",
    "sec.atomicEnergyProgram",
    "sec.fuelPowerRegulation",
    "L29",
    "L30",
    "L63",
    "L76",
  ],
  "financial-services": [
    "financialServices",
    "generalGovernment",
    "other",
    "judiciary",
    "treasury",
    "economy.stability",
    "economy.fiscal",
    "economy.competition",
    "order.courts",
    "governance.participation",
    "governance.openness",
    "governance.localAutonomy",
    "governance.administration",
    "governance.decisiveness",
    "sec.votingRightsStandards",
    "sec.governmentReorganization",
    "sec.smallBusinessCredit",
    "L01",
    "L03",
    "L08",
    "L36",
    "L43",
    "L44",
    "L47",
    "L65",
    "L67",
    "L68",
    "L69",
    "L70",
    "L71",
    "L74",
    "L83",
    "L84",
    "L85",
  ],
  "homeland-security": [
    "homelandSecurity",
    "borderSecurity",
    "immigration",
    "disasterRelief",
    "emergencyManagement",
    "sec.immigrationNationality",
    "sec.civilDefense",
    "L07",
    "L32",
    "L49",
    "L55",
  ],
  "interior-environment": [
    "interior",
    "environment",
    "landConservation",
    "parks",
    "environment.conservation",
    "environment.stewardship",
    "environment.resourceDev",
    "environment.extraction",
    "society.tradition",
    "sec.parksMonuments",
    "sec.cleanRivers",
    "sec.mineralGrazingLands",
    "L28",
    "L31",
    "L33",
    "L41",
    "L75",
  ],
  "labor-hhs-education": [
    "education",
    "health",
    "healthcare",
    "labor",
    "publicHealth",
    "welfare",
    "incomeSecurity",
    "employment",
    "hospital",
    "economy.workerSecurity",
    "economy.householdIncome",
    "education.universalSchooling",
    "education.teacherCorps",
    "education.adultSkills",
    "education.attainment",
    "education.standards",
    "health.universalCare",
    "health.socialInsurance",
    "health.prevention",
    "health.outcomes",
    "health.responsibility",
    "health.providerChoice",
    "health.systemEfficiency",
    "society.womensOpportunity",
    "society.socialMobility",
    "society.familyStability",
    "sec.socialInsuranceExpansion",
    "sec.laborManagementRelations",
    "sec.hospitalConstruction",
    "sec.publicBroadcasting",
    "sec.federalAidSchools",
    "sec.literacyVocational",
    "sec.scholarshipsIndependent",
    "sec.maternalChildWelfare",
    "sec.fairEmployment",
    "sec.medicalResearchInstitutes",
    "sec.healthPlansMarkets",
    "sec.publicAssistanceReform",
    "L02",
    "L04",
    "L06",
    "L10",
    "L11",
    "L12",
    "L13",
    "L14",
    "L16",
    "L17",
    "L18",
    "L19",
    "L20",
    "L21",
    "L38",
    "L39",
    "L51",
    "L52",
    "L58",
    "L79",
    "L80",
    "L81",
    "L82",
    "L90",
    "L91",
  ],
  "legislative-branch": [
    "legislativeBranch",
    "congress",
    "legislature",
    "governmentAccountabilityOffice",
    "governance.integrity",
    "L45",
  ],
  "milcon-va": [
    "militaryConstruction",
    "veterans",
    "veteransAffairs",
    "sec.servicemensReadjustment",
    "sec.veteransHealthPensions",
    "sec.defenseHousing",
    "L57",
  ],
  "state-foreign-operations": [
    "foreignAffairs",
    "foreignAid",
    "diplomacy",
    "stateDepartment",
    "defense.diplomacy",
    "defense.institutions",
    "defense.softPower",
    "sec.mutualSecurity",
    "sec.collectiveDefense",
    "L54",
    "L89",
  ],
  "transportation-hud": [
    "transportation",
    "infrastructure",
    "housing",
    "housingAndAgriculture",
    "publicTransit",
    "highways",
    "publicHousing",
    "infrastructure.publicHousing",
    "infrastructure.transit",
    "infrastructure.condition",
    "infrastructure.highways",
    "infrastructure.ownership",
    "infrastructure.development",
    "sec.nationalHighwaysFreight",
    "sec.urbanRenewal",
    "sec.urbanTransitCommuter",
    "L22",
    "L23",
    "L24",
    "L25",
    "L26",
    "L64",
  ],
};

const OPENING_SERVICES_PREFIX = "opening-services:";
const PRIMARY_SUFFIX = ".primary";

function isCountryPrefix(segment: string): boolean {
  if (segment.length < 2 || segment.length > 3 || segment === "sec") return false;
  for (let i = 0; i < segment.length; i++) {
    const code = segment.charCodeAt(i);
    if (code < 97 || code > 122) return false;
  }
  return true;
}

function accountKey(programId: string): string {
  let key = programId.toLowerCase();
  if (key.startsWith(OPENING_SERVICES_PREFIX)) {
    key = key.slice(OPENING_SERVICES_PREFIX.length);
  } else {
    const dotIndex = key.indexOf(".");
    if (dotIndex > 0 && isCountryPrefix(key.slice(0, dotIndex))) {
      key = key.slice(dotIndex + 1);
    }
  }
  if (key.endsWith(PRIMARY_SUFFIX)) {
    key = key.slice(0, -PRIMARY_SUFFIX.length);
  }
  return key;
}

const jurisdiction = new Map<string, USAppropriationId>();
for (const item of US_APPROPRIATIONS) {
  for (const key of authorities[item.id]) jurisdiction.set(accountKey(key), item.id);
}

export function usAppropriationForProgram(programId: string): USAppropriationId {
  // Unclassified authorizations are filed under General Government until given a specific owner.
  return jurisdiction.get(accountKey(programId)) ?? "financial-services";
}

const legacySecurityAccounts = new Set(
  [
    "defense.diplomacy",
    "defense.institutions",
    "defense.softPower",
    "defense.security",
    "defense.defenseIndustry",
    "defense.armedForces",
    "defense.projection",
    "sec.civilDefense",
    "sec.mutualSecurity",
    "sec.collectiveDefense",
    "sec.reserveForces",
  ].map(accountKey)
);

export function nationalAnnualSecurityProgram(programId: string, countryId?: string): boolean {
  const prefix = `${(countryId ?? "US").toLowerCase()}.`;
  return programId.startsWith(prefix) && legacySecurityAccounts.has(accountKey(programId));
}

export function usAnnualSecurityProgram(programId: string): boolean {
  return nationalAnnualSecurityProgram(programId, "US");
}

export function usAppropriationForLine(
  line: Pick<SupplyStatementLine, "fixed" | "programId" | "kind">
): USAppropriationId | null {
  if (!line.programId || line.fixed || (line.kind !== "annual" && line.kind !== "unpriced"))
    return null;
  return usAppropriationForProgram(line.programId);
}

export function statementForUSAppropriation(
  statement: SupplyStatement,
  packageId: USAppropriationId | null
): SupplyStatement {
  const lines = statement.lines.filter((line) => usAppropriationForLine(line) === packageId);
  const complete = statement.complete && lines.every((line) => line.baselineAnnual !== null);
  type Amount = "baselineAnnual" | "currentAnnual" | "proposedAnnual";
  function sum(field: Amount): number | null {
    if (!complete) return null;
    return lines.reduce((value, line) => value + (line[field] ?? 0), 0);
  }
  return {
    ...statement,
    lines,
    complete,
    bookedReference: null,
    baselineTotal: sum("baselineAnnual"),
    currentTotal: sum("currentAnnual"),
    proposedTotal: sum("proposedAnnual"),
    unpricedChanges: lines.some(
      (line) => line.baselineAnnual === null && line.proposedPercent !== line.currentPercent
    ),
  };
}
