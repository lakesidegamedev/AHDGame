import type { Db } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { climateFeedbackStateCollection } from "@/lib/db/repositories/climateFeedbackState";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { livingConflictsCollection } from "@/lib/db/repositories/livingConflicts";
import { organizationLegislationCollection } from "@/lib/db/repositories/organizationLegislation";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { orgActionRecordsCollection } from "@/lib/db/repositories/orgActions";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import type {
  OrganizationLegislation,
  OrganizationMembership,
} from "@/lib/db/types/internationalOrganization";
import type { OrgActionRecordDoc } from "@/lib/db/types/orgEnhancements";
import type { LivingConflictState } from "@/lib/livingConflict/types";
import type { ClimateFeedbackState } from "@/lib/crises/climateTurn";

export type LongTermCrisisSlug = "climate" | "ai" | "refugees";

export interface LongTermCrisisSummary {
  slug: LongTermCrisisSlug;
  title: string;
  shortTitle: string;
  statusLabel: string;
  riskTone: "error" | "warning" | "info" | "success";
  headlineMetricLabel: string;
  headlineMetricValue: string;
  summary: string;
  activeOrgs: string[];
  activeResolutions: number;
  warIncentive: string;
  embargoIncentive: string;
  cooperationIncentive: string;
  countryStatus: Array<{
    countryId: string;
    countryName: string;
    inPact: boolean;
    orgs: string[];
    exposure: "High" | "Moderate" | "Elevated";
  }>;
  activePolicies: Array<{
    id: string;
    organizationId: string;
    title: string;
    kind: string;
  }>;
}

export interface LongTermCrisesOverview {
  currentTurn: number;
  currentYear: number;
  crises: LongTermCrisisSummary[];
}

const CLIMATE_ORGS = ["PARIS_ACCORD", "CLIMATE_ADAPTATION_PACT", "G20", "UN"] as const;
const AI_ORGS = ["AI_SAFETY_ACCORD", "G7", "G20", "CRITICAL_MINERALS_CLUB"] as const;
const REFUGEE_ORGS = ["REFUGEE_COMPACT", "UN", "EU", "WHO"] as const;

const HIGH_CLIMATE_EXPOSURE = new Set(["US", "BR", "CN", "IN", "AU", "ES", "IT", "GR", "TR", "NG"]);
const HIGH_AI_EXPOSURE = new Set(["US", "CN", "UK", "DE", "FR", "JP", "CA", "KR"]);

function buildCountryRows(
  memberships: readonly Pick<OrganizationMembership, "organizationId" | "countryId">[],
  targetOrgs: readonly string[],
  highExposureSet: ReadonlySet<string>,
  warCountries: ReadonlySet<string> = new Set()
) {
  const byCountry = new Map<string, string[]>();
  for (const m of memberships) {
    if (!targetOrgs.includes(m.organizationId)) continue;
    const list = byCountry.get(m.countryId) ?? [];
    if (!list.includes(m.organizationId)) list.push(m.organizationId);
    byCountry.set(m.countryId, list);
  }

  return Object.entries(COUNTRY_CONFIGS)
    .map(([countryId, cfg]) => {
      const orgs = byCountry.get(countryId) ?? [];
      const exposure: "High" | "Moderate" | "Elevated" =
        highExposureSet.has(countryId) || warCountries.has(countryId)
          ? "High"
          : orgs.length > 0
            ? "Elevated"
            : "Moderate";
      return {
        countryId,
        countryName: cfg.name,
        inPact: orgs.length > 0,
        orgs,
        exposure,
      };
    })
    .sort(
      (a, b) =>
        Number(b.exposure === "High") - Number(a.exposure === "High") ||
        a.countryId.localeCompare(b.countryId)
    )
    .slice(0, 18);
}

/** Shared server loader for the persistent Climate, AI, and Refugee global crises. */
export async function loadLongTermCrisesOverview(db: Db): Promise<LongTermCrisesOverview> {
  const gameState = await gameStateCollection<{
    _id: string;
    currentTurn?: number;
    currentYear?: number;
  }>(db).findOne({ _id: "current" }, { projection: { currentTurn: 1, currentYear: 1 } });

  const currentTurn = gameState?.currentTurn ?? 0;
  const currentYear = gameState?.currentYear ?? 2027;

  const [climateState, livingConflicts, activeWars, memberships, activeLeg, activeOrgActions] =
    await Promise.all([
      climateFeedbackStateCollection<ClimateFeedbackState>(db).findOne({ _id: "world" }),
      livingConflictsCollection<LivingConflictState>(db)
        .find(
          { defKey: { $in: ["ai_labour_shock", "climate_migration"] } },
          { projection: { defKey: 1, status: 1, phaseLevel: 1, intensity: 1 } }
        )
        .toArray(),
      conflictsCollection<Pick<ConflictDoc, "_id" | "sideA" | "sideB" | "status">>(db)
        .find(
          { status: { $ne: "resolved" } },
          { projection: { "sideA.countries": 1, "sideB.countries": 1, status: 1 } }
        )
        .toArray(),
      organizationMembershipsCollection<OrganizationMembership>(db)
        .find({}, { projection: { organizationId: 1, countryId: 1 } })
        .toArray(),
      organizationLegislationCollection<OrganizationLegislation>(db)
        .find(
          { status: "active" },
          { projection: { _id: 1, organizationId: 1, title: 1, type: 1 } }
        )
        .limit(60)
        .toArray(),
      orgActionRecordsCollection<OrgActionRecordDoc>(db)
        .find(
          { status: "active" },
          { projection: { _id: 1, organizationId: 1, title: 1, kind: 1 } }
        )
        .limit(40)
        .toArray(),
    ]);

  const pressure = climateState?.pressure ?? 0.2;
  const pressurePct = Math.round(pressure * 100);
  const tons = climateState?.globalTonsPerCapita ?? 4.7;
  const aiConflict = livingConflicts.find((c) => c.defKey === "ai_labour_shock");
  const migrationConflict = livingConflicts.find((c) => c.defKey === "climate_migration");

  const warCountries = new Set<string>();
  for (const w of activeWars) {
    for (const c of w.sideA?.countries ?? []) warCountries.add(c);
    for (const c of w.sideB?.countries ?? []) warCountries.add(c);
  }

  const pickPolicies = (orgs: readonly string[]) => [
    ...activeLeg
      .filter((l) => orgs.includes(l.organizationId))
      .map((l) => ({
        id: l._id.toString(),
        organizationId: l.organizationId,
        title: l.title || l.type.replace(/_/g, " "),
        kind: l.type.replace(/_/g, " "),
      })),
    ...activeOrgActions
      .filter((a) => orgs.includes(a.organizationId))
      .map((a) => ({
        id: a._id.toString(),
        organizationId: a.organizationId,
        title: a.title,
        kind: a.kind.replace(/_/g, " "),
      })),
  ];

  const climatePolicies = pickPolicies(CLIMATE_ORGS);
  const aiPolicies = pickPolicies(AI_ORGS);
  const refugeePolicies = pickPolicies(REFUGEE_ORGS);

  const climateTone = pressure >= 0.65 ? "error" : pressure >= 0.4 ? "warning" : "info";
  const aiIntensity = aiConflict ? Math.round(aiConflict.intensity) : 20;
  const aiTone = aiIntensity >= 60 ? "error" : aiIntensity >= 35 ? "warning" : "info";
  const refugeePressure =
    activeWars.length * 18 + (migrationConflict ? Math.round(migrationConflict.intensity) : 15);
  const refugeeTone = refugeePressure >= 60 ? "error" : refugeePressure >= 30 ? "warning" : "info";

  return {
    currentTurn,
    currentYear,
    crises: [
      {
        slug: "climate",
        title: "Global Climate Crisis",
        shortTitle: "Climate Change",
        statusLabel:
          pressure >= 0.65
            ? "Critical warming"
            : pressure >= 0.4
              ? "Escalating"
              : "Active long-term",
        riskTone: climateTone,
        headlineMetricLabel: "Warming pressure",
        headlineMetricValue: `${pressurePct}% (${tons.toFixed(1)} t/cap)`,
        summary:
          "Rising emissions erode farm yields, drive energy and insurance costs higher, strain budgets after uninsured disasters, and trigger climate migration surges.",
        activeOrgs: [...CLIMATE_ORGS],
        activeResolutions: climatePolicies.length,
        warIncentive:
          "Droughts, water/food stress, and Arctic/mineral access raise regional friction.",
        embargoIncentive:
          "Carbon border tariffs (CBAM) and sanctions penalize high-emission free-riders.",
        cooperationIncentive:
          "Joint Paris Accord and Adaptation Pact funds cut transition cost sharply vs acting solo.",
        countryStatus: buildCountryRows(memberships, CLIMATE_ORGS, HIGH_CLIMATE_EXPOSURE),
        activePolicies: climatePolicies.slice(0, 12),
      },
      {
        slug: "ai",
        title: "AI Labour & Compute Race",
        shortTitle: "AI Crisis",
        statusLabel: aiConflict ? `Phase ${aiConflict.phaseLevel}` : "Simmering",
        riskTone: aiTone,
        headlineMetricLabel: "Shock intensity",
        headlineMetricValue: `${aiIntensity}/100`,
        summary:
          "Automation displaces routine work faster than retraining adapts while major powers race for chips, rare earths, and frontier compute dominance.",
        activeOrgs: [...AI_ORGS],
        activeResolutions: aiPolicies.length,
        warIncentive:
          "Semiconductor and critical-mineral chokepoints make strait and supply disputes explosive.",
        embargoIncentive:
          "Chip export controls and tech embargoes slow rival frontier AI and defense builds.",
        cooperationIncentive:
          "AI Safety Accord audits and pooled compute standards protect public trust and stability.",
        countryStatus: buildCountryRows(memberships, AI_ORGS, HIGH_AI_EXPOSURE),
        activePolicies: aiPolicies.slice(0, 12),
      },
      {
        slug: "refugees",
        title: "Global Refugee & Displacement Crisis",
        shortTitle: "Global Refugees",
        statusLabel:
          activeWars.length > 0
            ? `${activeWars.length} active war driver${activeWars.length === 1 ? "" : "s"}`
            : "Climate-driven",
        riskTone: refugeeTone,
        headlineMetricLabel: "Displacement index",
        headlineMetricValue: `${refugeePressure}`,
        summary:
          "Wars and extreme climate disasters displace populations across borders, pressuring housing, jobs, social cohesion, and frontline governments.",
        activeOrgs: [...REFUGEE_ORGS],
        activeResolutions: refugeePolicies.length,
        warIncentive:
          "Unresolved border wars and spillover crises destabilize neighboring governments.",
        embargoIncentive:
          "Ceasefire demands, arms embargoes, and sanctions pressure states driving displacement.",
        cooperationIncentive:
          "Global Refugee Compact quotas and pooled reception funds keep frontline states afloat.",
        countryStatus: buildCountryRows(memberships, REFUGEE_ORGS, new Set(), warCountries),
        activePolicies: refugeePolicies.slice(0, 12),
      },
    ],
  };
}
