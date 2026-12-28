/**
 * NPP (Non-Player Politician) Generator
 * Generates AI-controlled politicians based on state party organization
 */

import { clamp } from "@/lib/numeric/rules";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { PolicyPositions, OfficeType } from "@/lib/db/types/character";
import type { LegislationType } from "@/lib/db/types/legislation";
import type { NPP, NPPPersonality } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import { generateUniqueNPPNameAndGender } from "./nameGenerator";
import { portraitAvatarPath } from "./portraitTokens";
import type { NPPGender, NPPEthnicity } from "@/lib/db/types/npp";
import type { CountryId } from "@/lib/constants/countries";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { deriveDomainPositions } from "./domainPositions";
import { NPP_ECONOMY_DEFAULTS } from "./economyDefaults";
import { NPP_POLITICAL_INFLUENCE_FLOOR } from "@shared/constants/formulas";
import {
  frontierFromPresence,
  getCountryRegionIds,
  getPartyFrontier,
  getPartyPresenceMap,
  isInFrontier,
  loadReentryRegions,
} from "@/lib/parties/partyFrontier";
import { holdPartyTerritory, withPartyTerritoryMutation } from "@/lib/parties/territoryMutation";
import { isPartyAdjacencyEnabled } from "@/lib/parties/adjacencyFlag";
import fs from "fs";
import path from "path";
import { JP_ETHNICITY_WEIGHTS } from "@/lib/countries/jp/data/jpNppEthnicity";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";

// ── Politician image pool (country/gender/ethnicity-gated) ───────────────────

interface PoliticianImage {
  /** Parsed from `url` at load; null when the filename carries no year. */
  photoYear?: number | null;
  id: string;
  name: string;
  /** Country the pool was built for — a CountryId, or an alias target below. */
  country: string;
  gender: NPPGender;
  ethnicity: NPPEthnicity;
  url: string;
}

/**
 * Countries that borrow another country's portrait pool.
 *
 * East Germany takes the modern German pool rather than a pool of SED
 * officials; Scotland and Wales take the UK pool. A country absent from both
 * this map and the data file simply gets no portrait, which is what every
 * non-US/UK country did before the pool was widened.
 */
const PORTRAIT_COUNTRY_ALIASES: Record<string, string> = {
  DD: "DE",
  SCO: "UK",
  WAL: "UK",
};

let politicianImageCache: PoliticianImage[] | null = null;

/**
 * Year the photograph is from, read out of its source URL.
 *
 * Commons filenames sometimes carry the year ("...portrait_2019.jpg"), mostly
 * for modern photos, so this filters out press images that would wreck a
 * historical world. Parsed from the URL rather than stored as a second field:
 * a duplicated year could drift from the image it describes.
 *
 * Deliberately conservative. An unparsed URL yields null, and null means
 * "unknown", not "old": an undated portrait stays eligible everywhere.
 */
export function photoYearFromUrl(url: string): number | null {
  const m = /(1[89]\d\d|20\d\d)/.exec(url);
  if (!m) return null;
  const year = Number(m[1]);
  return Number.isFinite(year) ? year : null;
}

function loadPoliticianImages(): PoliticianImage[] {
  if (politicianImageCache) return politicianImageCache;
  try {
    const filePath = path.join(process.cwd(), "src", "data", "npp-politician-images.json");
    if (!fs.existsSync(filePath)) return [];
    const data = JSON.parse(fs.readFileSync(filePath, "utf-8")) as PoliticianImage[];
    politicianImageCache = data
      .filter((p) => p.url)
      .map((p) => ({ ...p, photoYear: photoYearFromUrl(p.url) }));
    return politicianImageCache;
  } catch {
    return [];
  }
}

/**
 * How far AFTER the in-game year a photograph may still be used.
 *
 * Asymmetric on purpose. A 1953 world drawing a 2015 press photo is the bug;
 * a 2019 world drawing a 2024 photo is not — near-contemporary reads fine, and
 * being strict forwards would strip the modern pool for no gain. Twenty years
 * keeps 1953 clear of everything from the 1980s on while leaving every modern
 * era its full set.
 */
const PORTRAIT_FUTURE_GRACE_YEARS = 20;

/** Portraits plausible for a world at `year`. Null year (no clock) keeps them all. */
export function portraitsForYear<T extends { photoYear?: number | null }>(
  pool: T[],
  year: number | null | undefined
): T[] {
  if (year == null || !Number.isFinite(year)) return pool;
  const eligible = pool.filter(
    (p) => p.photoYear == null || p.photoYear <= year + PORTRAIT_FUTURE_GRACE_YEARS
  );
  // Never empty the pool: a country whose every portrait is dated modern still
  // needs a face, and a missing portrait is worse than an anachronistic one.
  return eligible.length > 0 ? eligible : pool;
}

/**
 * Pick a random image from the politician pool filtered by country, gender, and ethnicity.
 * Falls back progressively: exact match → country+gender → country only.
 * Excludes any portrait whose real-world name matches the NPP's generated name to avoid
 * accidentally assigning e.g. Hillary Clinton's photo to an NPP also named Hillary Clinton.
 * Returns an internal route path with an opaque token, so neither the URL nor the
 * response names the person in the photograph.
 */
export function selectPoliticianImage(
  countryId: CountryId,
  gender: NPPGender,
  ethnicity: NPPEthnicity,
  nppName: string,
  /**
   * Live in-game year. Filters out photographs that could not exist yet — a
   * 1953 politician drawing a 2010s press photo. Omitted/null keeps the whole
   * pool, so a world with no era clock is unchanged.
   */
  year?: number | null
): string | undefined {
  const nppNameLower = nppName.toLowerCase();
  const poolCountry = PORTRAIT_COUNTRY_ALIASES[countryId] ?? countryId;
  const all = portraitsForYear(
    loadPoliticianImages().filter(
      (p) => p.country === poolCountry && p.name.toLowerCase() !== nppNameLower
    ),
    year
  );
  if (all.length === 0) return undefined;

  const byGenderAndEthnicity = all.filter((p) => p.gender === gender && p.ethnicity === ethnicity);
  const byGender =
    byGenderAndEthnicity.length > 0 ? byGenderAndEthnicity : all.filter((p) => p.gender === gender);
  const pool = byGender.length > 0 ? byGender : all;

  const chosen = pool[Math.floor(Math.random() * pool.length)];
  return portraitAvatarPath(chosen.id);
}

// ── Ethnicity weighted random ─────────────────────────────────────────────────

// Approximate demographic proportions per country — used to assign NPP ethnicity
// so images stay representative of each country's political class.
const ETHNICITY_WEIGHTS: Record<string, Array<[NPPEthnicity, number]>> = {
  US: [
    ["white", 60],
    ["hispanic", 18],
    ["black", 13],
    ["asian", 6],
    ["other", 3],
  ],
  UK: [
    ["white", 81],
    ["asian", 7],
    ["other", 7],
    ["black", 3],
    ["hispanic", 2],
  ],
  // The countries below were on DEFAULT_ETHNICITY_WEIGHTS until their portrait
  // pools existed, which meant a Japanese or Nigerian NPP was assigned "white"
  // 70% of the time. The weights track each country's own political class, and
  // they must stay in step with the ethnicity tags the portrait builder writes
  // (COUNTRIES in scripts/build-npp-portraits.mjs) or the exact-match tier of
  // selectPoliticianImage never hits and every pick falls back to gender only.
  DE: [
    ["white", 88],
    ["asian", 4],
    ["other", 5],
    ["black", 2],
    ["hispanic", 1],
  ],
  DD: [
    ["white", 95],
    ["asian", 2],
    ["other", 2],
    ["black", 1],
    ["hispanic", 0],
  ],
  FR: [
    ["white", 82],
    ["black", 7],
    ["other", 7],
    ["asian", 3],
    ["hispanic", 1],
  ],
  IT: [
    ["white", 91],
    ["other", 4],
    ["black", 3],
    ["asian", 1],
    ["hispanic", 1],
  ],
  ES: [
    ["white", 87],
    ["hispanic", 7],
    ["other", 3],
    ["black", 2],
    ["asian", 1],
  ],
  SE: [
    ["white", 86],
    ["other", 7],
    ["asian", 4],
    ["black", 2],
    ["hispanic", 1],
  ],
  TR: [
    ["white", 93],
    ["other", 5],
    ["asian", 1],
    ["black", 1],
    ["hispanic", 0],
  ],
  RU: [
    ["white", 88],
    ["asian", 6],
    ["other", 5],
    ["black", 1],
    ["hispanic", 0],
  ],
  IE: [
    ["white", 90],
    ["other", 4],
    ["asian", 3],
    ["black", 2],
    ["hispanic", 1],
  ],
  AT: [
    ["white", 90],
    ["other", 5],
    ["asian", 3],
    ["black", 1],
    ["hispanic", 1],
  ],
  GR: [
    ["white", 92],
    ["other", 4],
    ["asian", 2],
    ["black", 1],
    ["hispanic", 1],
  ],
  FI: [
    ["white", 93],
    ["other", 4],
    ["asian", 2],
    ["black", 1],
    ["hispanic", 0],
  ],
  JP: JP_ETHNICITY_WEIGHTS,
  CN: [
    ["asian", 98],
    ["other", 2],
    ["white", 0],
    ["black", 0],
    ["hispanic", 0],
  ],
  NG: [
    ["black", 97],
    ["other", 2],
    ["white", 1],
    ["asian", 0],
    ["hispanic", 0],
  ],
  // Brazil's political class does not map cleanly onto these five buckets;
  // "hispanic" is the closest available label for the pardo/branco majority and
  // is what the BR portraits are tagged with.
  BR: [
    ["hispanic", 62],
    ["white", 22],
    ["black", 12],
    ["other", 3],
    ["asian", 1],
  ],
  SCO: [
    ["white", 92],
    ["asian", 4],
    ["other", 2],
    ["black", 1],
    ["hispanic", 1],
  ],
  WAL: [
    ["white", 93],
    ["asian", 3],
    ["other", 2],
    ["black", 1],
    ["hispanic", 1],
  ],
};

const DEFAULT_ETHNICITY_WEIGHTS: Array<[NPPEthnicity, number]> = [
  ["white", 70],
  ["black", 10],
  ["hispanic", 10],
  ["asian", 8],
  ["other", 2],
];

export function weightedRandomEthnicity(countryId: CountryId): NPPEthnicity {
  const weights = ETHNICITY_WEIGHTS[countryId] ?? DEFAULT_ETHNICITY_WEIGHTS;
  const total = weights.reduce((sum, [, w]) => sum + w, 0);
  let r = Math.random() * total;
  for (const [value, weight] of weights) {
    r -= weight;
    if (r <= 0) return value;
  }
  return weights[weights.length - 1][0];
}

/**
 * Configuration for NPP generation
 */
interface NPPGenerationConfig {
  state: string;
  party: string;
  countryId?: CountryId;
  targetOffice?: OfficeType | null;
  quality?: number; // -20 to +30 based on party org
  /**
   * Live in-game year. Keeps a 1953 politician from drawing a 2010s press
   * photo. Omitted = no era clock, whole portrait pool.
   */
  year?: number | null;
}

/**
 * Reusable state for callers that generate several NPPs in one operation.
 *
 * One-off callers can omit this and retain the database-backed uniqueness
 * check. Bulk callers should load active names once, then share this context
 * across calls so generation does not rescan the whole NPP collection per row.
 */
export interface NPPGenerationContext {
  existingNames: Set<string>;
  /**
   * Party positions already loaded by the caller, keyed `${countryId}:${sequentialId}`.
   * A hit replaces the per-NPP party read; a miss falls back to it.
   */
  partyPositions?: ReadonlyMap<string, Pick<PoliticalParty, "economicPosition" | "socialPosition">>;
  /** Legislation types projected for stances, loaded once by a bulk caller. */
  legislationTypes?: LegislationType[];
}

/** Live NPP names for a bulk caller, read once instead of once per generated NPP. */
export async function loadNppNameContext(db: Db): Promise<NPPGenerationContext> {
  const rows = await nppsCollection(db)
    .find({ retiredAt: null }, { projection: { name: 1 } })
    .toArray();
  return { existingNames: new Set(rows.map((row) => row.name)) };
}

/**
 * Generate a random number within a range
 */
function randomInRange(min: number, max: number): number {
  return Math.random() * (max - min) + min;
}

/**
 * Calculate quality bonus based on party org level
 * @param partyOrg 0-100 party organization level
 * @returns -20 to +30 quality modifier
 */
export function calculateQualityBonus(partyOrg: number): number {
  // At 50 org: 0% bonus
  // At 80 org: +30% bonus
  // At 30 org: -20% bonus
  return (partyOrg - 50) * 0.6;
}

/**
 * Generate personality traits for an NPP
 * @param quality Quality bonus affects trait ranges
 */
function generatePersonality(quality: number = 0): NPPPersonality {
  // Base ranges: 30-70, quality shifts the center
  const qualityShift = quality * 0.3;

  return {
    loyalty: clamp(randomInRange(30 + qualityShift, 70 + qualityShift), 0, 100),
    ambition: clamp(randomInRange(20, 80), 0, 100), // Ambition less affected by quality
    stubbornness: clamp(randomInRange(20 - qualityShift * 0.5, 60 - qualityShift * 0.5), 0, 100),
  };
}

/**
 * Generate policy positions based on party alignment
 * @param party The political party
 * @param countryId The country (required for sequentialId lookups)
 * @param quality Quality bonus affects how close to party median
 */
// LegislationTypes are seed-driven and rarely change at runtime — cache them
// across NPP generations within a single process to avoid a full collection
// scan per NPP during bulk seeding. Cleared on next process restart so admin
// edits via the legislation-type CRUD UI propagate without manual reset.
import { createDbScopedCache } from "@/lib/db/clientScopedCache";
const legislationTypeCache = createDbScopedCache<{ rows: LegislationType[]; at: number }>();
const LEGISLATION_TYPE_CACHE_TTL_MS = 60_000;

async function getLegislationTypesCached(
  db: Awaited<ReturnType<typeof getDb>>
): Promise<LegislationType[]> {
  const now = Date.now();
  const cached = legislationTypeCache.peek(db);
  if (cached && now - cached.at < LEGISLATION_TYPE_CACHE_TTL_MS) {
    return cached.rows;
  }
  const rows = await legislationTypesCollection(db)
    .find(
      {},
      {
        projection: {
          _id: 1,
          "policyOptions.stance": 1,
          "policyOptions.economic": 1,
          "policyOptions.social": 1,
        },
      }
    )
    .toArray();
  legislationTypeCache.set(db, { rows, at: now });
  return rows;
}

async function generatePolicyPositions(
  db: Db,
  partyId: string,
  countryId: CountryId,
  quality: number = 0,
  context?: NPPGenerationContext
): Promise<PolicyPositions> {
  // Parties are uniquely identified by (sequentialId, countryId).
  const seqId = parseInt(partyId, 10);
  const party = !Number.isFinite(seqId)
    ? null
    : (context?.partyPositions?.get(`${countryId}:${seqId}`) ??
      (await politicalPartiesCollection(db).findOne({ sequentialId: seqId, countryId })));

  // Default positions if party not found
  let baseEconomic = 0;
  let baseSocial = 0;

  if (party) {
    baseEconomic = party.economicPosition;
    baseSocial = party.socialPosition;
  }

  // Higher quality = closer to party median (less variance)
  // Quality ranges from -20 to +30, normalize to variance factor
  const varianceFactor = Math.max(0.5, 2 - (quality + 20) / 25);

  // Generate positions with variance around party base
  const economic = clamp(baseEconomic + randomInRange(-varianceFactor, varianceFactor), -5, 5);

  const social = clamp(baseSocial + randomInRange(-varianceFactor, varianceFactor), -5, 5);

  const economicRounded = Math.round(economic * 10) / 10;
  const socialRounded = Math.round(social * 10) / 10;

  // Derive per-legislation-type stances so the cross-pressure resolver has
  // ideology + donor signal beyond the small economic tint.
  const legislationTypes = context?.legislationTypes ?? (await getLegislationTypesCached(db));
  const domainPositions = deriveDomainPositions(legislationTypes, economicRounded, socialRounded);

  return {
    economic: economicRounded,
    social: socialRounded,
    domainPositions,
  };
}

/**
 * Generate political influence for NPPs
 * All NPPs start at 10% (the NPP decay floor) regardless of office
 */
function generatePoliticalInfluence(): number {
  // All NPPs start at the decay floor; per-turn decay can't take them below it.
  return NPP_POLITICAL_INFLUENCE_FLOOR;
}

/**
 * Generate favorability based on party org and quality
 */
function generateFavorability(quality: number = 0): number {
  // Base favorability around 45-55, quality affects it
  const base = 50 + quality * 0.2;
  return clamp(randomInRange(base - 10, base + 10), 20, 80);
}

/**
 * Generate a single NPP
 */
export async function generateNPP(
  config: NPPGenerationConfig,
  context?: NPPGenerationContext,
  dbArg?: Db
): Promise<NPP> {
  const db = dbArg ?? (await getDb());

  // One-off creation checks the database. Bulk callers share a set loaded once
  // for the operation, avoiding one full NPP scan for every generated row.
  const existingNames = context
    ? [...context.existingNames]
    : (await nppsCollection(db).find({ retiredAt: null }).project({ name: 1 }).toArray()).map(
        (n) => n.name
      );

  const quality = config.quality ?? 0;
  const now = new Date();

  // Use explicitly provided countryId, defaulting to US
  const countryId = config.countryId ?? ("US" as const);

  // Generate unique name with gender for image selection (country-specific names)
  const nameResult = generateUniqueNPPNameAndGender(existingNames, 100, countryId, config.year);
  if (!nameResult) {
    throw new Error("Failed to generate unique NPP name");
  }
  const { name, gender } = nameResult;
  context?.existingNames.add(name);

  // Assign ethnicity weighted by country demographics, then pick a matching portrait
  const ethnicity = weightedRandomEthnicity(countryId);
  const avatarUrl = selectPoliticianImage(countryId, gender, ethnicity, name, config.year);

  // Generate components
  const personality = generatePersonality(quality);
  const policies = await generatePolicyPositions(db, config.party, countryId, quality, context);
  const politicalInfluence = generatePoliticalInfluence();
  const favorability = generateFavorability(quality);

  const npp: NPP = {
    _id: new ObjectId(),
    name,
    gender,
    ethnicity,
    countryId,
    homeState: config.state,
    politicalInfluence,
    favorability,
    policies,
    party: config.party,
    currentOffice: config.targetOffice ?? null,
    ...(avatarUrl && { avatarUrl }),
    personality,
    generatedAt: now,
    retiredAt: null,
    influenceState: {
      totalTimesInfluenced: 0,
    },
    // Economy fields — initialized at creation (donor base 1 so NPPs earn a
    // small donor income from turn one) via the shared SSOT so every creation
    // path stays consistent.
    ...NPP_ECONOMY_DEFAULTS,
    // Cross-pressure voting modifiers — initialized empty so the decay
    // pass always has a stable object to iterate.
    bucketApprovals: {},
    // Election cooldown tracking — initialized empty for consistent shape.
    electionCooldowns: {},
    createdAt: now,
    updatedAt: now,
  };

  return npp;
}

/**
 * Generate and save an NPP to the database
 */
export async function createNPP(
  config: NPPGenerationConfig,
  context?: NPPGenerationContext,
  dbArg?: Db
): Promise<NPP> {
  const db = dbArg ?? (await getDb());
  const countryId = config.countryId ?? "US";
  return withPartyTerritoryMutation(db, [{ countryId, partyId: config.party }], async () => {
    let effectiveConfig = config;
    const sequentialPartyId = parseInt(config.party, 10);
    if (Number.isSafeInteger(sequentialPartyId) && sequentialPartyId > 0) {
      effectiveConfig = { ...config, party: String(sequentialPartyId) };
      const { presence, frontier } = await getPartyFrontier(db, countryId, effectiveConfig.party);
      if (!isInFrontier(presence, frontier, config.state)) {
        // Economic/justice generators must not create distant partisan footholds
        // as a side effect. Keep the requested NPP, but independent affiliation.
        effectiveConfig = { ...config, party: "independent" };
      }
    }
    const npp = await generateNPP(effectiveConfig, context, db);

    // Assign sequential ID
    const sequentialId = await getNextSequentialId(db, "npp");
    const nppWithId: NPP = { ...npp, sequentialId };

    await nppsCollection(db).insertOne(nppWithId);

    return nppWithId;
  });
}

/**
 * Batches createNPP calls to avoid per-NPP round trips.
 *
 * Claims a country's listed parties' territory and reads their regions,
 * presence, and renewal rows once; updates presence in memory as NPPs land.
 * While held, no other writer can move these parties' territory, so the
 * frontier answer matches createNPP. Parties outside partiesByCountry are
 * claimed and read individually on first use.
 *
 * Callers must `close` in `finally`.
 */
export interface NppCreationBatch {
  create(config: NPPGenerationConfig, context?: NPPGenerationContext): Promise<NPP>;
  close(): Promise<void>;
}

export function openNppCreationBatch(
  db: Db,
  partiesByCountry: ReadonlyMap<string, readonly string[]>
): NppCreationBatch {
  const hold = holdPartyTerritory(db);
  const regionsByCountry = new Map<string, string[]>();
  const presenceByParty = new Map<string, Set<string>>();
  const reentryByParty = new Map<string, string[]>();
  let legislationTypes: LegislationType[] | undefined;
  let adjacencyEnabled: Promise<boolean> | undefined;

  const territoryKey = (countryId: string, partyId: string) => `${countryId}:${partyId}`;
  const normalize = (partyId: string) => String(parseInt(partyId, 10));

  const loadTerritory = async (countryId: CountryId, partyId: string) => {
    if (presenceByParty.has(territoryKey(countryId, partyId))) return;
    const listed = [...new Set((partiesByCountry.get(countryId) ?? []).map(normalize))];
    const group = (listed.includes(partyId) ? listed : [partyId]).filter(
      (id) =>
        !presenceByParty.has(territoryKey(countryId, id)) &&
        Number.isSafeInteger(Number(id)) &&
        Number(id) > 0
    );
    await hold.claim(group.map((id) => ({ countryId, partyId: id })));
    let regions = regionsByCountry.get(countryId);
    if (!regions) {
      regions = await getCountryRegionIds(db, countryId);
      regionsByCountry.set(countryId, regions);
    }
    const [presence, reentry] = await Promise.all([
      getPartyPresenceMap(db, countryId, group, regions),
      loadReentryRegions(db, countryId, group),
    ]);
    for (const id of group) {
      presenceByParty.set(territoryKey(countryId, id), presence.get(id) ?? new Set());
      reentryByParty.set(territoryKey(countryId, id), reentry.get(id) ?? []);
    }
  };

  return {
    async create(config, context) {
      const countryId = config.countryId ?? "US";
      let effectiveConfig = config;
      let heldPresence: Set<string> | undefined;
      const sequentialPartyId = parseInt(config.party, 10);
      if (Number.isSafeInteger(sequentialPartyId) && sequentialPartyId > 0) {
        const partyId = String(sequentialPartyId);
        effectiveConfig = { ...config, party: partyId };
        await loadTerritory(countryId, partyId);
        const key = territoryKey(countryId, partyId);
        const presence = presenceByParty.get(key)!;
        const regions = regionsByCountry.get(countryId)!;
        const frontier = frontierFromPresence(
          countryId,
          presence,
          regions,
          reentryByParty.get(key) ?? [],
          await (adjacencyEnabled ??= isPartyAdjacencyEnabled(db))
        );
        if (isInFrontier(presence, frontier, config.state)) {
          if (config.state && regions.includes(config.state)) heldPresence = presence;
          else if (!config.state) {
            // No region requested (an office filled outside any one region):
            // home the NPP in a region the party already holds, so the NPP
            // keeps the party and has a real home region.
            const home = [...presence].filter((id) => regions.includes(id)).sort()[0] ?? regions[0];
            if (home) effectiveConfig = { ...effectiveConfig, state: home };
          }
        } else {
          // Same rule as createNPP: no distant partisan foothold as a side effect.
          effectiveConfig = { ...config, party: "independent" };
        }
      }
      // Stances read the same projected types for every NPP: load them once.
      legislationTypes ??= context?.legislationTypes ?? (await getLegislationTypesCached(db));
      const npp = await generateNPP(
        effectiveConfig,
        context ? { ...context, legislationTypes } : undefined,
        db
      );
      const sequentialId = await getNextSequentialId(db, "npp");
      const nppWithId: NPP = { ...npp, sequentialId };
      await nppsCollection(db).insertOne(nppWithId);
      // The new NPP is presence for its party, exactly as a re-read would see it.
      heldPresence?.add(config.state);
      return nppWithId;
    },
    close: () => hold.release(),
  };
}

/**
 * Calculate how many NPPs a party should generate based on its current org.
 * - 100% org = fill every election in state
 * - Every 20% below 100% reduces NPPs by 1
 * - Minimum 1 NPP per party per state
 * @param totalElections Total elections in the state
 * @param partyOrg Party current organization (0-100) in this state
 * @returns Number of NPPs to generate
 */
export function calculateNPPsToGenerate(totalElections: number, partyOrg: number): number {
  const reduction = Math.floor((100 - partyOrg) / 20);
  return Math.max(1, totalElections - reduction);
}

// ── Technocrat NPP spawn ──────────────────────────────────────────────────────

const CENTRAL_BANKER_GIVEN = [
  "Reginald",
  "Margaret",
  "Otto",
  "Hannah",
  "Augustus",
  "Eleanor",
  "Theodore",
  "Iris",
];
const CENTRAL_BANKER_FAMILY = [
  "Finch",
  "Harding",
  "Voss",
  "Marchetti",
  "Okafor",
  "Lindqvist",
  "Castellan",
  "Pillai",
];

function pickTechnocratName(): string {
  const g = CENTRAL_BANKER_GIVEN[Math.floor(Math.random() * CENTRAL_BANKER_GIVEN.length)];
  const f = CENTRAL_BANKER_FAMILY[Math.floor(Math.random() * CENTRAL_BANKER_FAMILY.length)];
  return `${g} ${f}`;
}

/**
 * Spawn a technocrat NPP (non-political AI actor) for a given role, e.g. an
 * autonomous central-bank chair. Technocrats are excluded from election entry,
 * bill voting, action AI, and fund generation — they exist to hold an
 * appointed office and act within that office's narrow scope.
 */
export function buildTechnocratNppDoc(
  countryId: CountryId,
  role: string,
  now: Date = new Date()
): NPP {
  return {
    _id: new ObjectId(),
    countryId,
    name: pickTechnocratName(),
    homeState: "",
    politicalInfluence: 0,
    favorability: 50,
    policies: { economic: 0, social: 0, domainPositions: {} },
    party: "",
    currentOffice: null,
    personality: { loyalty: 50, ambition: 50, stubbornness: 50 },
    generatedAt: now,
    retiredAt: null,
    createdAt: now,
    updatedAt: now,
    isTechnocrat: true,
    technocratRole: role,
    funds: 0,
    actionPoints: 0,
  };
}

export async function spawnTechnocratNpp(db: Db, countryId: CountryId, role: string): Promise<NPP> {
  const doc = buildTechnocratNppDoc(countryId, role);
  await nppsCollection(db).insertOne(doc);
  return doc;
}
