import { ObjectId, type Db } from "mongodb";
import {
  COUNTRY_CONFIGS,
  getCountryConfig,
  getHeadOfStateOfficeType,
  type CountryId,
} from "@/lib/constants/countries";
import type { NPP } from "@/lib/db/types/npp";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { isBackgroundInPreset } from "@/lib/world/eraRoster";
import { isRpBackgroundCountry, type RegionMode } from "@/lib/world/rp/rpModeManifest";
import {
  hasPlayerHeadOfGovernment,
  isEvilKeirTargetedCountry,
  isNppGovernedWithoutPlayerHead,
  type EvilKeirConfig,
  type GovernmentHeadOwnership,
} from "./rules/config";

export const EXECUTIVE_FALLBACK_OFFICE_TYPES = [
  "president",
  "generalSecretary",
  "premier",
  "primeMinister",
  "chancellor",
  "chairmanOfPresidium",
  "paramountLeader",
] as const;

export type AntagonistHeadNpp = NPP;

export type AntagonistHeadSource =
  "government_formation" | "elected_official" | "ruling_party_chair";

export interface ResolvedAntagonistHead {
  npp: AntagonistHeadNpp;
  source: AntagonistHeadSource;
}

const HEAD_NPP_PROJECTION = {
  name: 1,
  party: 1,
  personality: 1,
  "policies.economic": 1,
  "policies.domainPositions.trade": 1,
  "policies.domainPositions.defense": 1,
} as const;

const SHADOW_PLACEHOLDER_HEAD_ID = new ObjectId("000000000000000000000000");

function buildOfficePriorityList(countryId: CountryId, preset?: string | null): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const headOffice = getHeadOfStateOfficeType(getCountryConfig(countryId, preset ?? undefined));
  for (const office of [headOffice, ...EXECUTIVE_FALLBACK_OFFICE_TYPES]) {
    if (!office || seen.has(office)) continue;
    seen.add(office);
    ordered.push(office);
  }
  return ordered;
}

/**
 * Resolves the NPP acting as head of state/government for antagonist actions.
 * Prefers the governmentFormation head, then falls back to seated executive
 * officials and the ruling party chair so newly bootstrapped countries with
 * pending formations (such as 2027 CN) remain operable on Turn 1.
 */
export async function resolveAntagonistHead(
  db: Db,
  countryId: CountryId,
  government: {
    status?: string;
    presidentNppId?: ObjectId | null;
    pmNppId?: ObjectId | null;
    hosNppId?: ObjectId | null;
  } | null,
  options?: {
    preset?: string | null;
    requireFormedForFormationHead?: boolean;
  }
): Promise<ResolvedAntagonistHead | null> {
  const npps = nppsCollection<AntagonistHeadNpp>(db);
  const requireFormed = options?.requireFormedForFormationHead !== false;

  if (government && (!requireFormed || government.status === "formed")) {
    const candidateId =
      government.presidentNppId ?? government.pmNppId ?? government.hosNppId ?? null;
    if (candidateId) {
      const npp = await npps.findOne({ _id: candidateId }, { projection: HEAD_NPP_PROJECTION });
      if (npp) return { npp, source: "government_formation" };
    }
  }

  const officePriority = buildOfficePriorityList(countryId, options?.preset);
  const officials = electedOfficialsCollection<{
    officeType?: string;
    nppId?: ObjectId | null;
    characterId?: ObjectId | null;
  }>(db);

  const executiveRows = await officials
    .find(
      { countryId, officeType: { $in: officePriority }, nppId: { $ne: null } },
      { projection: { officeType: 1, nppId: 1 } }
    )
    .toArray();

  if (executiveRows.length > 0) {
    const rank = new Map(officePriority.map((office, index) => [office, index]));
    executiveRows.sort(
      (a, b) =>
        (rank.get(a.officeType ?? "") ?? Number.MAX_SAFE_INTEGER) -
        (rank.get(b.officeType ?? "") ?? Number.MAX_SAFE_INTEGER)
    );
    for (const row of executiveRows) {
      if (!row.nppId) continue;
      const npp = await npps.findOne({ _id: row.nppId }, { projection: HEAD_NPP_PROJECTION });
      if (npp) return { npp, source: "elected_official" };
    }
  }

  const parties = politicalPartiesCollection<{
    chairId?: ObjectId | null;
    sequentialId?: number;
  }>(db);
  let rulingParty = await parties.findOne(
    { countryId, regimeStatus: "ruling" },
    { projection: { chairId: 1, sequentialId: 1 } }
  );
  if (!rulingParty) {
    const seededId = getCountryConfig(countryId, options?.preset ?? undefined).rulingPartyId;
    if (seededId != null) {
      rulingParty = await parties.findOne(
        { countryId, sequentialId: seededId },
        { projection: { chairId: 1, sequentialId: 1 } }
      );
    }
  }

  if (rulingParty?.chairId) {
    const directNpp = await npps.findOne(
      { _id: rulingParty.chairId },
      { projection: HEAD_NPP_PROJECTION }
    );
    if (directNpp) return { npp: directNpp, source: "ruling_party_chair" };

    const chairOfficial = await officials.findOne(
      { countryId, characterId: rulingParty.chairId, nppId: { $ne: null } },
      { projection: { nppId: 1 } }
    );
    if (chairOfficial?.nppId) {
      const npp = await npps.findOne(
        { _id: chairOfficial.nppId },
        { projection: HEAD_NPP_PROJECTION }
      );
      if (npp) return { npp, source: "ruling_party_chair" };
    }
  }

  return null;
}

/** Deterministic placeholder identity used only when logging shadow-mode audits without a seated head. */
export function createShadowPlaceholderHead(countryId: CountryId): Pick<NPP, "_id" | "name"> {
  const countryName = COUNTRY_CONFIGS[countryId]?.name ?? countryId;
  return {
    _id: SHADOW_PLACEHOLDER_HEAD_ID,
    name: `${countryName} Pending Executive`,
  };
}

export interface HeadOwnershipInspection {
  hasPlayerHead: boolean;
  isNppGoverned: boolean;
}

/**
 * Inspects whether a country's head-of-government seat is held by a human
 * player character or an NPP. Avoids extra queries when `governmentFormations`
 * already records the head; otherwise performs one indexed lookup on
 * `electedOfficials` for executive offices.
 */
export async function inspectGovernmentHeadOwnership(
  db: Db,
  countryId: CountryId,
  government: (GovernmentHeadOwnership & { status?: string }) | null | undefined,
  preset?: string | null
): Promise<HeadOwnershipInspection> {
  if (hasPlayerHeadOfGovernment(government)) {
    return { hasPlayerHead: true, isNppGoverned: false };
  }
  if (isNppGovernedWithoutPlayerHead(government)) {
    return { hasPlayerHead: false, isNppGoverned: true };
  }

  const officePriority = buildOfficePriorityList(countryId, preset);
  const rows = await electedOfficialsCollection<{
    officeType?: string;
    characterId?: ObjectId | null;
    nppId?: ObjectId | null;
  }>(db)
    .find(
      { countryId, officeType: { $in: officePriority } },
      { projection: { officeType: 1, characterId: 1, nppId: 1 } }
    )
    .toArray();

  if (rows.length > 0) {
    const rank = new Map(officePriority.map((office, index) => [office, index]));
    rows.sort(
      (a, b) =>
        (rank.get(a.officeType ?? "") ?? Number.MAX_SAFE_INTEGER) -
        (rank.get(b.officeType ?? "") ?? Number.MAX_SAFE_INTEGER)
    );
    const top = rows[0];
    if (top?.characterId != null) {
      return { hasPlayerHead: true, isNppGoverned: false };
    }
    if (top?.nppId != null) {
      return { hasPlayerHead: false, isNppGoverned: true };
    }
  }

  return { hasPlayerHead: false, isNppGoverned: false };
}

/**
 * Lists all countries eligible for Evil Keir runs right now: explicit config
 * countries plus (when `autoIncludeNppGoverned` is true) any formed/pending
 * country whose head seat is held by an NPP with no player character.
 */
export async function listEligibleAntagonistCountries(
  db: Db,
  config: EvilKeirConfig,
  preset?: string | null,
  regionMode?: RegionMode
): Promise<CountryId[]> {
  if (!config.enabled || config.mode === "off") return [];
  let resolvedRegionMode = regionMode;
  let resolvedPreset = preset;
  if (resolvedRegionMode === undefined || resolvedPreset == null) {
    const gs = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { regionMode: 1, preset: 1 } }
    );
    if (resolvedRegionMode === undefined) {
      resolvedRegionMode = gs?.regionMode === "rp" ? "rp" : "full";
    }
    if (resolvedPreset == null) {
      resolvedPreset = gs?.preset ?? null;
    }
  }
  const candidates = new Set<CountryId>(config.countries);

  if (config.autoIncludeNppGoverned !== false) {
    const formations = await governmentFormationsCollection<
      GovernmentHeadOwnership & { _id: string; status?: string }
    >(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            status: 1,
            pmCharacterId: 1,
            presidentCharacterId: 1,
            hosCharacterId: 1,
            pmNppId: 1,
            presidentNppId: 1,
            hosNppId: 1,
          },
        }
      )
      .limit(80)
      .toArray();

    for (const gov of formations) {
      const id = gov._id as CountryId;
      if (!(id in COUNTRY_CONFIGS)) continue;
      if (isBackgroundInPreset(resolvedPreset, id)) continue;
      if (isRpBackgroundCountry(resolvedPreset, id, resolvedRegionMode)) continue;
      if (hasPlayerHeadOfGovernment(gov)) {
        candidates.delete(id);
        continue;
      }
      if (isNppGovernedWithoutPlayerHead(gov)) {
        candidates.add(id);
      }
    }

    // Presidential systems (notably US) often record the seated head only on
    // `electedOfficials` rather than on `governmentFormations`, so discover
    // NPP-led executives there too while still yielding to player heads and
    // respecting RP background exclusions.
    const officialHeads = await electedOfficialsCollection<{
      countryId?: string;
      characterId?: ObjectId | null;
      nppId?: ObjectId | null;
    }>(db)
      .find(
        {
          officeType: { $in: [...EXECUTIVE_FALLBACK_OFFICE_TYPES] },
          $or: [{ nppId: { $ne: null } }, { characterId: { $ne: null } }],
        },
        { projection: { countryId: 1, characterId: 1, nppId: 1 } }
      )
      .limit(200)
      .toArray();
    for (const row of officialHeads) {
      const id = row.countryId as CountryId | undefined;
      if (!id || !(id in COUNTRY_CONFIGS)) continue;
      if (isBackgroundInPreset(resolvedPreset, id)) continue;
      if (isRpBackgroundCountry(resolvedPreset, id, resolvedRegionMode)) continue;
      if (row.characterId != null) continue;
      if (row.nppId != null && !candidates.has(id)) {
        candidates.add(id);
      }
    }
  }

  const eligible: CountryId[] = [];
  for (const countryId of [...candidates].sort()) {
    if (isBackgroundInPreset(resolvedPreset, countryId)) continue;
    if (isRpBackgroundCountry(resolvedPreset, countryId, resolvedRegionMode)) continue;
    const gov = await governmentFormationsCollection<
      GovernmentHeadOwnership & { _id: string; status?: string }
    >(db).findOne(
      { _id: countryId },
      {
        projection: {
          status: 1,
          pmCharacterId: 1,
          presidentCharacterId: 1,
          hosCharacterId: 1,
          pmNppId: 1,
          presidentNppId: 1,
          hosNppId: 1,
        },
      }
    );
    const ownership = await inspectGovernmentHeadOwnership(db, countryId, gov, resolvedPreset);
    if (isEvilKeirTargetedCountry(config, countryId, null, ownership)) {
      eligible.push(countryId);
    }
  }
  return eligible;
}
