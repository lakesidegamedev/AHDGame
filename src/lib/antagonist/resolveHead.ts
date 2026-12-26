import { ObjectId, type Db } from "mongodb";
import {
  COUNTRY_CONFIGS,
  getCountryConfig,
  getHeadOfStateOfficeType,
  type CountryId,
} from "@/lib/constants/countries";
import type { NPP } from "@/lib/db/types/npp";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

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
