import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import type { CountryConfig, CountryId } from "@/lib/constants/countries";
import { COUNTRY_CONFIGS } from "@/lib/constants/countriesTables";
import { isParliamentarySystem } from "@/lib/constants/countriesCore";
import { getTreasuryIdentity, type TreasuryIdentity } from "@/lib/constants/treasuryIdentity";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import {
  getVotingUpperChamberKey,
  resolveCountryOfficeLayout,
} from "@/lib/countries/rules/officeLayout";
import type { CycleAnchors } from "@/lib/elections/cycleAnchorContext";
import type { SupplyPlan } from "../rules";
import { MAX_OMNIBUS_YEARS, MIN_OMNIBUS_YEARS, OMNIBUS_YEARS } from "./omnibus";

export type AmendmentAuthorityMode = "us_floor_leaders" | "largest_party_chair";

export interface NationalBudgetCosmeticSkin {
  workbenchTitle: string;
  workbenchSubtitle?: string;
  ministryLabel: string;
  measureLabel: string;
  shortMeasureNoun: string;
  continuationLabel: string;
  scopeAdjective: string;
  palette: readonly [string, string, string];
  accent: string;
  accentSoft: string;
  glyph: string;
  serif: "cjk" | "mono";
}

export interface NationalBudgetProfile {
  countryId: CountryId;
  usesNationalOmnibus: true;
  durationYears: number;
  electionCycleTurns: number;
  governingCycleAnchorKey: keyof CycleAnchors | null;
  originChamberKey: string;
  originChamberName: string;
  originChamberShortName: string;
  upperChamberKey: string | null;
  upperChamberName: string | null;
  upperChamberShortName: string | null;
  bicameralVoting: boolean;
  executiveTitle: string;
  executiveShortTitle: string;
  executiveOfficeKey: string;
  usesGovernmentFormation: boolean;
  amendmentAuthorityMode: AmendmentAuthorityMode;
  amendmentAuthorityLabel: string;
  filibusterExempt: boolean;
  legislatureName: string;
  cosmetic: NationalBudgetCosmeticSkin;
}

interface CountryBudgetSkinOverride {
  workbenchTitle?: string;
  workbenchSubtitle?: string;
  shortMeasureNoun?: string;
  titlePrefix?: string;
  measureTitleNoun?: string;
  continuationTitle?: string;
  continuationOptionLabel?: string;
  scopeAdjective?: string;
}

const COUNTRY_BUDGET_SKIN_OVERRIDES: Partial<Record<CountryId, CountryBudgetSkinOverride>> = {
  US: {
    workbenchTitle: "United States federal omnibus",
    shortMeasureNoun: "omnibus",
    titlePrefix: "Federal",
    measureTitleNoun: "Omnibus Appropriations Act",
    continuationTitle: "Federal Continuing Resolution",
    continuationOptionLabel: "Continuing resolution (4t)",
    scopeAdjective: "federal",
  },
  UK: {
    workbenchTitle: "HM Treasury Finance Bill",
    workbenchSubtitle: "His Majesty's Treasury · Finance & Supply",
    shortMeasureNoun: "Finance Bill",
    measureTitleNoun: "Finance and Supply Bill",
    continuationTitle: "Interim Supply Resolution",
    continuationOptionLabel: "Interim supply resolution (4t)",
    scopeAdjective: "national",
  },
  DE: {
    workbenchTitle: "Bundeshaushaltsgesetz",
    workbenchSubtitle: "Federal Budget Act · Bundesfinanzministerium",
    shortMeasureNoun: "Bundeshaushalt",
    measureTitleNoun: "Bundeshaushaltsgesetz (Federal Budget Act)",
    continuationTitle: "Provisional Budget Resolution",
    continuationOptionLabel: "Provisional supply (4t)",
    scopeAdjective: "federal",
  },
  JP: {
    workbenchTitle: "General Account Budget",
    workbenchSubtitle: "一般会計予算 · Ministry of Finance",
    shortMeasureNoun: "Budget Bill",
    measureTitleNoun: "General Account Budget Bill",
    continuationTitle: "Provisional Budget Resolution",
    continuationOptionLabel: "Provisional budget (4t)",
    scopeAdjective: "national",
  },
  CA: {
    workbenchTitle: "Federal Budget & Appropriations",
    workbenchSubtitle: "Department of Finance Canada",
    shortMeasureNoun: "Budget Bill",
    measureTitleNoun: "Federal Budget and Appropriations Act",
    continuationTitle: "Interim Supply Bill",
    continuationOptionLabel: "Interim supply (4t)",
    scopeAdjective: "federal",
  },
  IE: {
    workbenchTitle: "Finance & Appropriation Bill",
    workbenchSubtitle: "Buiséad Náisiúnta · Department of Finance",
    shortMeasureNoun: "Finance Bill",
    measureTitleNoun: "Finance and Appropriation Bill",
    continuationTitle: "Interim Supply Resolution",
    continuationOptionLabel: "Interim supply (4t)",
    scopeAdjective: "national",
  },
  BR: {
    workbenchTitle: "Orçamento Nacional Plurianual",
    workbenchSubtitle: "National Multi-Year Budget · Ministério da Fazenda",
    shortMeasureNoun: "Budget Act",
    measureTitleNoun: "Lei Orçamentária Plurianual (National Budget Act)",
    continuationTitle: "Provisional Supply Resolution",
    continuationOptionLabel: "Provisional supply (4t)",
    scopeAdjective: "federal",
  },
  FR: {
    workbenchTitle: "Loi de finances",
    workbenchSubtitle: "Finance Bill · Ministère des Finances",
    shortMeasureNoun: "Loi de finances",
    measureTitleNoun: "Loi de finances (Finance Bill)",
    continuationTitle: "Provisional Appropriations Decree",
    continuationOptionLabel: "Provisional credits (4t)",
    scopeAdjective: "national",
  },
  IT: {
    workbenchTitle: "Legge di bilancio",
    workbenchSubtitle: "Budget Law · Ministero del Tesoro",
    shortMeasureNoun: "Budget Law",
    measureTitleNoun: "Legge di bilancio (Budget Law)",
    continuationTitle: "Provisional Budget Authorization",
    continuationOptionLabel: "Provisional budget (4t)",
    scopeAdjective: "national",
  },
  ES: {
    workbenchTitle: "Presupuestos Generales del Estado",
    workbenchSubtitle: "General State Budget · Ministerio de Hacienda",
    shortMeasureNoun: "State Budget",
    measureTitleNoun: "Ley de Presupuestos Generales (State Budget Act)",
    continuationTitle: "Extended Budget Resolution",
    continuationOptionLabel: "Budget extension (4t)",
    scopeAdjective: "national",
  },
  SE: {
    workbenchTitle: "Statsbudget",
    workbenchSubtitle: "Central Government Budget · Finansdepartementet",
    shortMeasureNoun: "Budget Bill",
    measureTitleNoun: "Statsbudget (Budget Bill)",
    continuationTitle: "Interim Budget Resolution",
    continuationOptionLabel: "Interim budget (4t)",
    scopeAdjective: "national",
  },
  CN: {
    workbenchTitle: "Central Government Budget",
    workbenchSubtitle: "国家预算 · Ministry of Finance",
    shortMeasureNoun: "Budget Plan",
    measureTitleNoun: "Central Government Budget Plan",
    continuationTitle: "Interim Budget Resolution",
    continuationOptionLabel: "Interim supply (4t)",
    scopeAdjective: "central",
  },
  DD: {
    workbenchTitle: "Staatshaushaltsplan",
    workbenchSubtitle: "State Budget Plan · Ministerium der Finanzen",
    shortMeasureNoun: "State Plan",
    measureTitleNoun: "Staatshaushaltsplan (State Budget Plan)",
    continuationTitle: "Provisional Budget Resolution",
    continuationOptionLabel: "Provisional plan (4t)",
    scopeAdjective: "state",
  },
  RU: {
    workbenchTitle: "State Budget Plan",
    workbenchSubtitle: "Государственный бюджет · Ministry of Finance",
    shortMeasureNoun: "Budget Plan",
    measureTitleNoun: "State Budget Act",
    continuationTitle: "Provisional Budget Resolution",
    continuationOptionLabel: "Provisional budget (4t)",
    scopeAdjective: "national",
  },
  NG: {
    workbenchTitle: "Federal Appropriation Bill",
    workbenchSubtitle: "Federal Ministry of Finance",
    shortMeasureNoun: "Appropriation Bill",
    measureTitleNoun: "Federal Appropriation Act",
    continuationTitle: "Interim Supply Resolution",
    continuationOptionLabel: "Interim supply (4t)",
    scopeAdjective: "federal",
  },
};

const GOVERNING_CYCLE_ANCHOR_BY_COUNTRY: Partial<Record<CountryId, keyof CycleAnchors>> = {
  US: "president",
  UK: "ukCommons",
  DE: "deBundestag",
  JP: "jpShugiin",
  IE: "ieDail",
  CA: "caCommons",
  BR: "brChamber",
  NG: "ngGeneral",
  CN: "cnNpcDelegate",
  FR: "frAssembly",
  IT: "itCamera",
  ES: "esCongreso",
  SE: "seRiksdag",
  TR: "trMeclis",
  GR: "grVouli",
  AT: "atNationalrat",
  FI: "fiEduskunta",
  DD: "ddVolkskammer",
  RU: "ruSupremeSoviet",
  PL: "plSejm",
  CS: "csFederalAssembly",
  HU: "huNationalAssembly",
  BLR: "ruRepublicSoviet",
  UKR: "ruRepublicSoviet",
  BAL: "ruRepublicSoviet",
  SCO: "scoHolyrood",
  WAL: "walSenedd",
  QC: "qcAssembly",
  AB: "abAssembly",
  RTX: "rtxAssembly",
  NEN: "nenAssembly",
  RCA: "rcaAssembly",
};

const NUMBER_WORDS: Record<number, string> = {
  2: "Two",
  3: "Three",
  4: "Four",
  5: "Five",
  6: "Six",
  7: "Seven",
};

export function numberToTitleWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

export function usesNationalOmnibus(scope: { countryId: string; stateId?: string }): boolean {
  return !scope.stateId && Object.hasOwn(COUNTRY_CONFIGS, scope.countryId.toUpperCase());
}

export function nationalBudgetDurationYears(config: CountryConfig): number {
  const layout = resolveCountryOfficeLayout(config);
  const execOffice = config.officeTypes.find((o) => o.key === layout.headOfGovernmentOfficeKey);
  const raw =
    config.governmentType === "presidential"
      ? (execOffice?.termYears ?? config.lowerElectionSystem?.termYears ?? OMNIBUS_YEARS)
      : (config.lowerElectionSystem?.termYears ?? execOffice?.termYears ?? OMNIBUS_YEARS);
  if (typeof raw !== "number" || !Number.isFinite(raw)) return OMNIBUS_YEARS;
  return Math.max(MIN_OMNIBUS_YEARS, Math.min(MAX_OMNIBUS_YEARS, Math.round(raw)));
}

function shortExecutiveTitle(executiveTitle: string): string {
  switch (executiveTitle) {
    case "President":
      return "Pres.";
    case "Prime Minister":
      return "PM";
    case "First Minister":
      return "First Min.";
    case "General Secretary":
      return "Gen. Sec.";
    case "First Secretary":
      return "First Sec.";
    default:
      return executiveTitle;
  }
}

const ALTERNATE_CYCLE_ANCHOR_BY_COUNTRY: Partial<Record<CountryId, keyof CycleAnchors>> = {
  RU: "ruUnionCongress",
};

export function resolveCountryCycleAnchorKey(
  countryId: CountryId,
  anchors?: Partial<CycleAnchors> | null
): keyof CycleAnchors | null {
  const alternate = ALTERNATE_CYCLE_ANCHOR_BY_COUNTRY[countryId];
  if (alternate && anchors?.[alternate] != null) {
    return alternate;
  }
  return GOVERNING_CYCLE_ANCHOR_BY_COUNTRY[countryId] ?? null;
}

export function resolveCountryCycleAnchorTurn(
  countryId: CountryId,
  anchors: Partial<CycleAnchors> | null | undefined
): number | undefined {
  if (!anchors) return undefined;
  const key = resolveCountryCycleAnchorKey(countryId, anchors);
  if (!key) return undefined;
  const value = anchors[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

export function resolveNationalBudgetProfile(
  countryId: CountryId,
  configOverride?: CountryConfig,
  treasuryOverride?: TreasuryIdentity
): NationalBudgetProfile {
  const config = configOverride ?? COUNTRY_CONFIGS[countryId] ?? COUNTRY_CONFIGS.US;
  const treasury = treasuryOverride ?? getTreasuryIdentity(countryId);
  const layout = resolveCountryOfficeLayout(config);
  const durationYears = nationalBudgetDurationYears(config);
  const electionCycleTurns = durationYears * TURNS_PER_YEAR;
  const lower = config.legislature.lowerChamber;
  const votingUpperKey = getVotingUpperChamberKey(config);
  const upper =
    votingUpperKey && config.legislature.upperChamber?.key === votingUpperKey
      ? config.legislature.upperChamber
      : null;
  const isUsCongress = countryHasFeature("congressionalAppropriations", countryId);
  const usesGovernmentFormation = isParliamentarySystem(config);
  const override = COUNTRY_BUDGET_SKIN_OVERRIDES[countryId];
  const shortMeasureNoun = override?.shortMeasureNoun ?? "Budget Bill";
  const scopeAdjective =
    override?.scopeAdjective ?? (config.name.includes("Federal") ? "federal" : "national");
  const workbenchTitle =
    override?.workbenchTitle ??
    (treasury.budgetTitleEn
      ? `${treasury.budgetTitle} (${treasury.budgetTitleEn})`
      : `${config.name} ${treasury.budgetTitle}`);
  const workbenchSubtitle =
    override?.workbenchSubtitle ?? treasury.nativeEn ?? treasury.native ?? treasury.registry;
  const measureLabel = `${durationYears}-year ${shortMeasureNoun}`;
  const continuationLabel = override?.continuationOptionLabel ?? "Interim supply resolution (4t)";
  const executiveTitle = config.executiveTitle;
  const amendmentAuthorityMode: AmendmentAuthorityMode = isUsCongress
    ? "us_floor_leaders"
    : "largest_party_chair";
  const amendmentAuthorityLabel = isUsCongress
    ? `${lower.shortName} and ${upper?.shortName ?? "Senate"} Majority Leaders`
    : `largest party leader in the ${lower.shortName}${upper ? ` or ${upper.shortName}` : ""} (or seated ${executiveTitle})`;

  return {
    countryId,
    usesNationalOmnibus: true,
    durationYears,
    electionCycleTurns,
    governingCycleAnchorKey: GOVERNING_CYCLE_ANCHOR_BY_COUNTRY[countryId] ?? null,
    originChamberKey: lower.key,
    originChamberName: lower.name,
    originChamberShortName: lower.shortName,
    upperChamberKey: upper?.key ?? null,
    upperChamberName: upper?.name ?? null,
    upperChamberShortName: upper?.shortName ?? null,
    bicameralVoting: Boolean(upper),
    executiveTitle,
    executiveShortTitle: shortExecutiveTitle(executiveTitle),
    executiveOfficeKey:
      layout.headOfGovernmentOfficeKey ?? layout.executiveOfficeKey ?? "president",
    usesGovernmentFormation,
    amendmentAuthorityMode,
    amendmentAuthorityLabel,
    filibusterExempt: isUsCongress,
    legislatureName: config.legislature.name,
    cosmetic: {
      workbenchTitle,
      workbenchSubtitle,
      ministryLabel: treasury.ministry,
      measureLabel,
      shortMeasureNoun,
      continuationLabel,
      scopeAdjective,
      palette: treasury.palette,
      accent: treasury.accent,
      accentSoft: treasury.accentSoft,
      glyph: treasury.glyph,
      serif: treasury.serif,
    },
  };
}

export function nationalOmnibusBillTitle(
  profile: NationalBudgetProfile,
  kind: SupplyPlan["kind"],
  periodStart: number,
  fiscalYear?: number | null
): string {
  const override = COUNTRY_BUDGET_SKIN_OVERRIDES[profile.countryId];
  const yearsWord = numberToTitleWord(profile.durationYears);
  const fySpan =
    fiscalYear != null
      ? `FY ${fiscalYear}-${fiscalYear + profile.durationYears - 1}`
      : `turn ${periodStart}`;
  if (kind === "continuation") {
    const base =
      override?.continuationTitle ??
      `${profile.cosmetic.scopeAdjective === "federal" ? "Federal" : "National"} Interim Supply Resolution`;
    return fiscalYear != null
      ? `${base} (FY ${fiscalYear}, turn ${periodStart})`
      : `${base} (turn ${periodStart})`;
  }
  if (override?.measureTitleNoun) {
    const prefix = override.titlePrefix ? `${override.titlePrefix} ` : "";
    return `${prefix}${yearsWord}-Year ${override.measureTitleNoun} (${fySpan})`;
  }
  return `${yearsWord}-Year ${profile.cosmetic.workbenchTitle} Bill (${fySpan})`;
}

export function nationalOmnibusBillSummary(
  profile: NationalBudgetProfile,
  kind: SupplyPlan["kind"],
  periodStart: number
): string {
  const yearsWord = numberToTitleWord(profile.durationYears).toLowerCase();
  if (kind === "continuation") {
    return `Temporary funding resolution preserving current ${profile.cosmetic.scopeAdjective} spending rates for up to four turns beginning on turn ${periodStart}.`;
  }
  const amendNote = profile.bicameralVoting
    ? `Starts in the ${profile.originChamberName}; the ${profile.amendmentAuthorityLabel} may amend spending levels during their 24-hour floor vote in exchange for whipping party votes FOR passage, returning amended bills between chambers for concurrence.`
    : `Starts in the ${profile.originChamberName}; the ${profile.amendmentAuthorityLabel} may amend spending levels during the 24-hour floor vote in exchange for whipping party votes FOR passage.`;
  return `${yearsWord.charAt(0).toUpperCase() + yearsWord.slice(1)}-year ${profile.cosmetic.scopeAdjective} ${profile.cosmetic.shortMeasureNoun} beginning on turn ${periodStart}. ${amendNote}`;
}
