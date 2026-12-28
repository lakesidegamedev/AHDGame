/**
 * Server loaders & pure classifiers for the `/world` globe's two cross-era
 * structural map modes (active in both A House Divided and A World Divided):
 *
 * 1. **Government Posture** (`peaceful` -> `neutral` -> `assertive` -> `aggressive`),
 *    derived from active conflicts, pending battle declarations, military unit
 *    posture, alliance alert posture, defense spending % GDP, tariffs, trade
 *    embargoes, nuclear buildup, and 2027 background countries' foreign policy
 *    hawkishness.
 * 2. **Governing Style** (`parliamentary`, `presidential`, `semiPresidential`,
 *    `hybrid`, `oneParty`, `authoritarian`, `absoluteMonarchy`, `theocracy`),
 *    derived from runtime `countryState` (read-only) overlaid on compiled
 *    era-resolved `COUNTRY_CONFIGS`.
 */

import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, getCountryConfig, type CountryId } from "@/lib/constants/countries";
import type { GovernmentType } from "@/lib/constants/countriesCoreTables";
import { governmentTypeLabelFor } from "@/lib/country/countryIdentity";
import { getOrganizationPosturesCollection } from "@/lib/db/collections/organizationPostures";
import { battleDeclarationsCollection } from "@/lib/db/repositories/battleDeclarations";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { countryStateCollection } from "@/lib/db/repositories/countryState";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { macroCountriesCollection } from "@/lib/db/repositories/macroCountries";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import { nuclearProgramsCollection } from "@/lib/db/repositories/nuclearPrograms";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";

// ── Governing Style ──────────────────────────────────────────────────────────

export type GoverningStyleId =
  | "parliamentary"
  | "presidential"
  | "semiPresidential"
  | "hybrid"
  | "oneParty"
  | "authoritarian"
  | "absoluteMonarchy"
  | "theocracy";

export interface GoverningStyleEntry {
  style: GoverningStyleId;
  label: string;
}

export interface GoverningStyleMapData {
  byCountry: Record<string, GoverningStyleEntry>;
}

export function classifyGoverningStyle(input: {
  governmentType: GovernmentType;
  governmentTypeLabel?: string;
  socialAxisPosition?: number;
}): GoverningStyleId {
  const lower = (input.governmentTypeLabel ?? "").toLowerCase();

  if (lower.includes("absolute monarchy")) return "absoluteMonarchy";
  if (lower.includes("islamic republic") || lower.includes("theocr")) return "theocracy";
  if (lower.includes("semi-presidential") || lower.includes("semipresidential")) {
    return "semiPresidential";
  }
  if (lower.includes("authoritarian") || lower.includes("autocrac") || lower.includes("junta")) {
    return "authoritarian";
  }
  if (lower.includes("transitional") || lower.includes("hybrid")) return "hybrid";
  if (lower.includes("one party") || lower.includes("one-party")) return "oneParty";
  if (input.governmentType === "onePartyState") return "oneParty";
  if (lower.includes("parliamentary") || lower.includes("constitutional monarchy")) {
    return "parliamentary";
  }
  if (
    input.governmentType === "parliamentaryMonarchy" ||
    input.governmentType === "parliamentaryRepublic"
  ) {
    return "parliamentary";
  }
  if (lower.includes("presidential") || input.governmentType === "presidential") {
    return "presidential";
  }
  if (typeof input.socialAxisPosition === "number" && input.socialAxisPosition >= 4) {
    return "authoritarian";
  }
  return "hybrid";
}

export async function loadWorldGoverningStyleData(
  db: Db,
  preset: string
): Promise<GoverningStyleMapData> {
  let stateDocs: Array<{
    _id: string;
    governmentType?: GovernmentType;
    governmentTypeLabelOverride?: string;
    socialAxisPosition?: number;
  }> = [];

  try {
    stateDocs = await countryStateCollection<{
      _id: string;
      governmentType?: GovernmentType;
      governmentTypeLabelOverride?: string;
      socialAxisPosition?: number;
    }>(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            governmentType: 1,
            governmentTypeLabelOverride: 1,
            socialAxisPosition: 1,
          },
        }
      )
      .toArray();
  } catch {
    stateDocs = [];
  }

  const byId = new Map(stateDocs.map((doc) => [doc._id, doc]));
  const byCountry: Record<string, GoverningStyleEntry> = {};

  for (const id of Object.keys(COUNTRY_CONFIGS) as CountryId[]) {
    const config = getCountryConfig(id, preset);
    const runtime = byId.get(id);
    const effectiveType: GovernmentType = runtime?.governmentType ?? config.governmentType;
    const label =
      runtime?.governmentTypeLabelOverride || governmentTypeLabelFor(id, effectiveType, preset);
    byCountry[id] = {
      style: classifyGoverningStyle({
        governmentType: effectiveType,
        governmentTypeLabel: label,
        socialAxisPosition: runtime?.socialAxisPosition,
      }),
      label,
    };
  }

  return { byCountry };
}

// ── Government Posture ───────────────────────────────────────────────────────

export type PostureTier = "peaceful" | "neutral" | "assertive" | "aggressive";

export interface PostureMapEntry {
  tier: PostureTier;
  score: number;
  summary: string;
}

export interface PostureMapData {
  byCountry: Record<string, PostureMapEntry>;
}

export interface PostureSignals {
  activeWarOffenseCount: number;
  activeWarDefenseCount: number;
  pendingBattleDeclarations: number;
  totalUnits: number;
  deployedOrAlertUnits: number;
  highestOrgPosture?: "reduced" | "standard" | "heightened" | "article5";
  defensePctGdp: number | null;
  activeEmbargoCount: number;
  economyWideTariffRate: number;
  targetedTariffCount: number;
  nuclearBuildup: boolean;
  macroHawkishness?: number | null;
}

const ORG_POSTURE_RANK: Record<string, number> = {
  reduced: 0,
  standard: 1,
  heightened: 2,
  article5: 3,
};

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function scoreGovernmentPosture(signals: PostureSignals): PostureMapEntry {
  let score = 15;
  const drivers: string[] = [];

  if (signals.macroHawkishness != null && Number.isFinite(signals.macroHawkishness)) {
    score = Math.round(Math.max(0, Math.min(1, signals.macroHawkishness)) * 70);
    if (signals.macroHawkishness >= 0.65) drivers.push("Hawkish stance");
    else if (signals.macroHawkishness <= 0.35) drivers.push("Dovish stance");
  }

  if (signals.activeWarOffenseCount > 0) {
    score += Math.min(50, 40 + (signals.activeWarOffenseCount - 1) * 10);
    drivers.push("Active war");
  } else if (signals.activeWarDefenseCount > 0) {
    score += 25;
    drivers.push("Defensive war");
  }

  if (signals.pendingBattleDeclarations > 0) {
    score += 20;
    drivers.push("Pending offensive");
  }

  if (signals.totalUnits > 0 && signals.deployedOrAlertUnits > 0) {
    const share = signals.deployedOrAlertUnits / signals.totalUnits;
    const bonus = Math.round(share * 15);
    if (bonus > 0) {
      score += bonus;
      if (share >= 0.35) drivers.push("Forward forces");
    }
  }

  if (signals.highestOrgPosture === "article5") {
    score += 20;
    drivers.push("Alliance alert");
  } else if (signals.highestOrgPosture === "heightened") {
    score += 10;
    drivers.push("Heightened alert");
  } else if (signals.highestOrgPosture === "reduced") {
    score -= 8;
  }

  if (signals.defensePctGdp != null && Number.isFinite(signals.defensePctGdp)) {
    if (signals.defensePctGdp >= 4) {
      score += 20;
      drivers.push("High defense spend");
    } else if (signals.defensePctGdp >= 2.2) {
      score += 10;
      drivers.push("Elevated defense spend");
    } else if (signals.defensePctGdp < 1.2) {
      score -= 5;
    }
  }

  if (signals.activeEmbargoCount > 0) {
    score += Math.min(18, signals.activeEmbargoCount * 6);
    drivers.push("Active embargoes");
  }

  const tariffScore =
    (signals.economyWideTariffRate > 10 ? 6 : 0) + Math.min(6, signals.targetedTariffCount * 2);
  if (tariffScore > 0) {
    score += tariffScore;
    drivers.push("Trade barriers");
  }

  if (signals.nuclearBuildup) {
    score += 8;
    drivers.push("Nuclear buildup");
  }

  const clamped = clampScore(score);
  const tier: PostureTier =
    clamped >= 60
      ? "aggressive"
      : clamped >= 35
        ? "assertive"
        : clamped >= 15
          ? "neutral"
          : "peaceful";

  return {
    tier,
    score: clamped,
    summary: drivers.length > 0 ? drivers.slice(0, 2).join(" · ") : "Balanced posture",
  };
}

function emptySignals(): PostureSignals {
  return {
    activeWarOffenseCount: 0,
    activeWarDefenseCount: 0,
    pendingBattleDeclarations: 0,
    totalUnits: 0,
    deployedOrAlertUnits: 0,
    defensePctGdp: null,
    activeEmbargoCount: 0,
    economyWideTariffRate: 0,
    targetedTariffCount: 0,
    nuclearBuildup: false,
    macroHawkishness: null,
  };
}

export async function loadWorldPostureMapData(db: Db, preset: string): Promise<PostureMapData> {
  const signalMap = new Map<string, PostureSignals>();
  const ensure = (countryId: string): PostureSignals => {
    let existing = signalMap.get(countryId);
    if (!existing) {
      existing = emptySignals();
      signalMap.set(countryId, existing);
    }
    return existing;
  };

  for (const id of Object.keys(COUNTRY_CONFIGS)) {
    ensure(id);
  }

  const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };

  const [
    conflicts,
    declarations,
    units,
    orgPostures,
    orgMemberships,
    tariffs,
    embargoes,
    budgets,
    nuclear,
    macroDocs,
  ] = await Promise.all([
    safe(
      () =>
        conflictsCollection(db)
          .find(
            { status: { $ne: "resolved" } },
            { projection: { sideA: 1, sideB: 1, treatyEntries: 1 } }
          )
          .toArray(),
      []
    ),
    safe(
      () =>
        battleDeclarationsCollection(db)
          .find({ status: "pending" }, { projection: { declarerCountry: 1 } })
          .toArray(),
      []
    ),
    safe(
      () =>
        militaryUnitsCollection(db)
          .find({}, { projection: { countryId: 1, posture: 1, theaterId: 1 } })
          .toArray(),
      []
    ),
    safe(async () => {
      const col = await getOrganizationPosturesCollection(db);
      return col.find({}, { projection: { organizationId: 1, posture: 1 } }).toArray();
    }, []),
    safe(
      () =>
        organizationMembershipsCollection(db)
          .find({}, { projection: { organizationId: 1, countryId: 1 } })
          .toArray(),
      []
    ),
    safe(
      () =>
        tariffsCollection(db)
          .find({}, { projection: { countryId: 1, scopeType: 1, rate: 1 } })
          .toArray(),
      []
    ),
    safe(
      () =>
        tradeEmbargoesCollection(db)
          .find({}, { projection: { sourceCountry: 1 } })
          .toArray(),
      []
    ),
    safe(
      () =>
        federalBudgetCollection(db)
          .find({}, { projection: { countryId: 1, gdp: 1, "spending.byCategory.defense": 1 } })
          .toArray(),
      []
    ),
    safe(
      () =>
        nuclearProgramsCollection(db)
          .find({}, { projection: { _id: 1, productionRate: 1, lastTestTurn: 1 } })
          .toArray(),
      []
    ),
    safe(
      () =>
        macroCountriesCollection<{
          _id: string;
          foreignPolicy?: { stance?: { hawkishness?: number } };
        }>(db)
          .find(
            { presetId: preset, retiredAt: null },
            { projection: { _id: 1, "foreignPolicy.stance.hawkishness": 1 } }
          )
          .toArray(),
      []
    ),
  ]);

  for (const conflict of conflicts) {
    const defending = new Set<string>();
    for (const entry of conflict.treatyEntries ?? []) {
      if (entry.defending && entry.countryId) defending.add(entry.countryId);
    }
    const sides = [...(conflict.sideA?.countries ?? []), ...(conflict.sideB?.countries ?? [])];
    for (const cid of sides) {
      if (!cid) continue;
      const s = ensure(cid);
      if (defending.has(cid)) s.activeWarDefenseCount += 1;
      else s.activeWarOffenseCount += 1;
    }
  }

  for (const decl of declarations) {
    if (!decl.declarerCountry) continue;
    ensure(decl.declarerCountry).pendingBattleDeclarations += 1;
  }

  for (const unit of units) {
    if (!unit.countryId) continue;
    const s = ensure(unit.countryId);
    s.totalUnits += 1;
    if (
      unit.posture === "alert" ||
      unit.posture === "forward" ||
      (unit.theaterId && unit.theaterId !== "reserve")
    ) {
      s.deployedOrAlertUnits += 1;
    }
  }

  const postureByOrg = new Map<string, "reduced" | "standard" | "heightened" | "article5">();
  for (const doc of orgPostures) {
    if (doc.organizationId && doc.posture) {
      postureByOrg.set(String(doc.organizationId), doc.posture);
    }
  }
  for (const member of orgMemberships) {
    const orgId = member.organizationId ? String(member.organizationId) : null;
    const cid = member.countryId ? String(member.countryId) : null;
    if (!orgId || !cid) continue;
    const posture = postureByOrg.get(orgId);
    if (!posture) continue;
    const s = ensure(cid);
    const currentRank = s.highestOrgPosture ? (ORG_POSTURE_RANK[s.highestOrgPosture] ?? -1) : -1;
    if ((ORG_POSTURE_RANK[posture] ?? -1) > currentRank) {
      s.highestOrgPosture = posture;
    }
  }

  for (const tariff of tariffs) {
    if (!tariff.countryId) continue;
    const s = ensure(tariff.countryId);
    if (tariff.scopeType === "economy_wide") {
      s.economyWideTariffRate = Math.max(s.economyWideTariffRate, tariff.rate ?? 0);
    } else if (tariff.scopeType === "origin_country") {
      s.targetedTariffCount += 1;
    }
  }

  for (const embargo of embargoes) {
    if (!embargo.sourceCountry) continue;
    ensure(embargo.sourceCountry).activeEmbargoCount += 1;
  }

  for (const budget of budgets) {
    if (!budget.countryId) continue;
    const defense = budget.spending?.byCategory?.defense;
    const gdp = budget.gdp;
    if (typeof defense === "number" && typeof gdp === "number" && gdp > 0) {
      ensure(budget.countryId).defensePctGdp = (defense / gdp) * 100;
    }
  }

  for (const prog of nuclear) {
    if (!prog._id) continue;
    if ((prog.productionRate ?? 0) > 0 || prog.lastTestTurn != null) {
      ensure(String(prog._id)).nuclearBuildup = true;
    }
  }

  for (const macro of macroDocs) {
    const hawk = macro.foreignPolicy?.stance?.hawkishness;
    if (typeof hawk === "number" && Number.isFinite(hawk)) {
      const id = String(macro._id).includes(":")
        ? String(macro._id).split(":").pop()!
        : String(macro._id);
      ensure(id).macroHawkishness = hawk;
    }
  }

  const byCountry: Record<string, PostureMapEntry> = {};
  for (const [countryId, signals] of signalMap) {
    byCountry[countryId] = scoreGovernmentPosture(signals);
  }
  return { byCountry };
}
