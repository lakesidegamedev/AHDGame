/**
 * Batched server-side loader for the dedicated `/world/nation/[entityId]`
 * page covering every sovereign background-macro nation on the world map.
 */
import type { Db } from "mongodb";
import {
  INTERNATIONAL_ORGANIZATIONS,
  isBuiltInInternationalOrganizationId,
} from "@/lib/constants/internationalOrganizations";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getCountryFlagUrlForEra } from "@/lib/constants/flags";
import { listConflictsForCountry } from "@/lib/db/collections/conflicts";
import { getCountryBriefsCollection } from "@/lib/db/collections/countryBriefs";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { macroCountriesCollection } from "@/lib/db/repositories/macroCountries";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import type { CountryBrief } from "@/lib/db/types/countryBrief";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { BACKGROUND_2027_CAPACITY_PER_GDP } from "@/lib/world/macro/background2027";
import { resolveBackgroundNationProfile } from "@/lib/world/macro/nationProfiles";
import { ACTIVE_MACRO_COUNTRY_FILTER } from "@/lib/world/macro/retirement";
import { MACRO_TURNS_PER_YEAR } from "@/lib/world/macro/seedBuilder";
import type { MacroCountryState } from "@/lib/world/macro/types";
import { getWorldEntityPresetManifest } from "@/lib/world/worldEntityManifest";

export interface MacroNationSectorRow {
  sectorType: string;
  capacity: number;
  sharePercent: number;
  productivity: number;
  domesticDemand: number;
}

export interface MacroNationResourceRow {
  resource: string;
  value: number;
}

export interface MacroNationPageData {
  entityId: string;
  displayName: string;
  regionLabel: string;
  economicSystem: "market" | "planned";
  provenance: MacroCountryState["dataQuality"]["provenance"];
  population: number;
  estimatedAnnualGdpAnchorMillions: number;
  gdpSource: "budget" | "macro_sectors";
  trendGrowthPercent: number | null;
  stabilityPercent: number;
  tradeExposurePercent: number;
  fiscalCapacityPercent: number;
  creditRating: string | null;
  debtToGdpPercent: number | null;
  lastMacroTickTurn: number | null;
  contributionComputedOnTurn: number;
  sectors: MacroNationSectorRow[];
  resources: MacroNationResourceRow[];
  policyOutlook: NonNullable<MacroCountryState["backgroundPolicyOutlook"]> | null;
  briefs: Pick<CountryBrief, "_id" | "kind" | "turn" | "headline" | "body" | "actions">[];
  unStatus: string;
  alliances: { id: string; name: string }[];
  relationships: { targetId: string; alignment: number; treatyState?: string }[];
  registeredCountryPath: string | null;
  flagUrl: string | null;
  flagCode: string | null;
  capital: string | null;
  currencyCode: string | null;
  currencyName: string | null;
  governmentLabel: string | null;
  isAtWar: boolean;
  activeConflicts: { id: string; conflictId: number; name: string; status: string }[];
}

function formatUnStatus(un: { memberSinceYear?: number; state?: string } | undefined): string {
  if (!un) return "Status unavailable";
  if (un.state === "admitted" || typeof un.memberSinceYear === "number") {
    return typeof un.memberSinceYear === "number"
      ? `UN Member (since ${un.memberSinceYear})`
      : "UN Member";
  }
  if (un.state) {
    const label = un.state.replaceAll("_", " ");
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  return "Non-member";
}

function isValidMacroEntityId(value: string): boolean {
  if (!value || value.length > 16) return false;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    const isUpper = ch >= 65 && ch <= 90;
    const isDigit = ch >= 48 && ch <= 57;
    const isSep = ch === 95 || ch === 45;
    if (!isUpper && !isDigit && !isSep) return false;
  }
  return true;
}

function estimateAnnualGdpMillions(
  macro: MacroCountryState,
  budgetGdp: number | undefined
): { value: number; source: "budget" | "macro_sectors" } {
  if (typeof budgetGdp === "number" && Number.isFinite(budgetGdp) && budgetGdp > 0) {
    return { value: Math.round(budgetGdp / 1_000_000), source: "budget" };
  }
  const totalCapacity = Object.values(macro.sectors ?? {}).reduce(
    (sum, sector) => sum + (sector?.capacity ?? 0),
    0
  );
  if (macro.dataQuality?.provenance === "authored-2027") {
    return {
      value: Math.round(totalCapacity / BACKGROUND_2027_CAPACITY_PER_GDP),
      source: "macro_sectors",
    };
  }
  return {
    value: Math.round(totalCapacity * MACRO_TURNS_PER_YEAR),
    source: "macro_sectors",
  };
}

/**
 * Load all display data for a sovereign background-macro nation page.
 * Returns null if no matching macro country document exists.
 */
export async function loadMacroNationPage(
  db: Db,
  rawEntityId: string
): Promise<MacroNationPageData | null> {
  const entityId = rawEntityId.trim().toUpperCase();
  if (!isValidMacroEntityId(entityId)) {
    return null;
  }

  const [gameState, macro, budget, briefs, memberships, conflicts] = await Promise.all([
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { preset: 1 } }),
    macroCountriesCollection<MacroCountryState>(db).findOne({
      entityId: entityId as MacroCountryState["entityId"],
      simulationTier: "background-macro",
      ...ACTIVE_MACRO_COUNTRY_FILTER,
    }),
    federalBudgetCollection<{
      _id: string;
      gdp?: number;
      debtToGdpRatio?: number;
      creditRating?: string;
    }>(db).findOne(
      { _id: getNationalBudgetId(entityId as never) },
      { projection: { gdp: 1, debtToGdpRatio: 1, creditRating: 1 } }
    ),
    getCountryBriefsCollection(db)
      .find(
        { countryId: entityId },
        { projection: { _id: 1, kind: 1, turn: 1, headline: 1, body: 1, actions: 1 } }
      )
      .sort({ turn: -1 })
      .limit(8)
      .toArray(),
    organizationMembershipsCollection<{ organizationId: string; countryId: string }>(db)
      .find({ countryId: entityId }, { projection: { organizationId: 1, countryId: 1 } })
      .toArray(),
    listConflictsForCountry(db, entityId),
  ]);

  if (!macro) return null;

  const preset = resolvePresetIdFromGameState(gameState);
  const manifest = getWorldEntityPresetManifest(preset);
  const entry = manifest.entries.find((item) => item.entityId === entityId);

  const sectorEntries = Object.entries(macro.sectors ?? {})
    .filter(([, state]) => state && Number.isFinite(state.capacity) && state.capacity > 0)
    .sort((a, b) => (b[1]?.capacity ?? 0) - (a[1]?.capacity ?? 0));
  const totalCapacity = sectorEntries.reduce((sum, [, state]) => sum + (state?.capacity ?? 0), 0);
  const sectors: MacroNationSectorRow[] = sectorEntries.map(([sectorType, state]) => ({
    sectorType,
    capacity: Math.round(state!.capacity),
    sharePercent: totalCapacity > 0 ? Math.round((state!.capacity / totalCapacity) * 1000) / 10 : 0,
    productivity: Math.round(state!.productivity * 100) / 100,
    domesticDemand: Math.round(state!.domesticDemand),
  }));

  const resources: MacroNationResourceRow[] = Object.entries(macro.resources ?? {})
    .filter(([, value]) => typeof value === "number" && Number.isFinite(value) && value > 0)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .map(([resource, value]) => ({ resource, value: Math.round(value ?? 0) }));

  const alliances = memberships.map((membership) => ({
    id: membership.organizationId,
    name: isBuiltInInternationalOrganizationId(membership.organizationId)
      ? INTERNATIONAL_ORGANIZATIONS[membership.organizationId].name
      : membership.organizationId,
  }));

  const gdpEstimate = estimateAnnualGdpMillions(macro, budget?.gdp);
  const unStatus = formatUnStatus(entry?.un);
  const profile = resolveBackgroundNationProfile(entityId);
  const activeConflicts = conflicts.map((c) => ({
    id: c._id,
    conflictId: c.conflictId,
    name: c.name || c._id,
    status: c.status,
  }));
  const relationships = (entry?.sphere.relationships ?? []).map((rel) => ({
    targetId: rel.sponsorId,
    alignment: rel.alignment,
    ...(rel.treatyState ? { treatyState: rel.treatyState } : {}),
  }));

  return {
    entityId,
    displayName: entry?.displayName ?? macro.displayName,
    regionLabel: entry?.region ? entry.region.replaceAll("-", " ") : "World",
    economicSystem: macro.economicSystem,
    provenance: macro.dataQuality.provenance,
    population: macro.population,
    estimatedAnnualGdpAnchorMillions: gdpEstimate.value,
    gdpSource: gdpEstimate.source,
    trendGrowthPercent:
      typeof macro.trendGrowth === "number" ? Math.round(macro.trendGrowth * 1000) / 10 : null,
    stabilityPercent: Math.round(macro.stability * 100),
    tradeExposurePercent: Math.round(macro.tradeExposure * 100),
    fiscalCapacityPercent: Math.round(macro.fiscalCapacity * 100),
    creditRating: budget?.creditRating ?? null,
    debtToGdpPercent:
      typeof budget?.debtToGdpRatio === "number"
        ? Math.round(budget.debtToGdpRatio * 1000) / 10
        : null,
    lastMacroTickTurn: macro.lastMacroTickTurn,
    contributionComputedOnTurn: macro.contribution.computedOnTurn,
    sectors,
    resources,
    policyOutlook: macro.backgroundPolicyOutlook ?? null,
    briefs,
    unStatus,
    alliances,
    relationships,
    registeredCountryPath:
      macro.dataQuality.provenance === "authored-2027"
        ? `/country/${entityId.toLowerCase()}`
        : null,
    flagUrl: profile ? getCountryFlagUrlForEra(profile.flagCode, preset, 320) : null,
    flagCode: profile?.flagCode ?? null,
    capital: profile?.capital ?? null,
    currencyCode: profile?.currencyCode ?? null,
    currencyName: profile?.currencyName ?? null,
    governmentLabel: profile?.governmentLabel ?? null,
    isAtWar: activeConflicts.length > 0,
    activeConflicts,
  };
}
