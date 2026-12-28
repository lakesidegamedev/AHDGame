import { withSessionDb } from "@/lib/db/sessionDb";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { initialBoardSeats } from "@/lib/corporations/board/rules";
import type { CountryId } from "@/lib/constants/countries";
import type { CorporationType } from "@/lib/constants/corporations";
import { COUNTRY_CURRENCY_MAP, getSeedCurrencyCode } from "@/lib/constants/currencies";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getNationalIdentity } from "@/lib/constants/nationalIdentity";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

/** Canonical "is this a state-owned National Corporation" reader. */
export function isStateOwned(
  corp: Pick<Corporation, "countryOwnerId" | "ownershipState">
): boolean {
  return !!corp.countryOwnerId || corp.ownershipState === "stateOwned";
}

/**
 * Build a fresh National Corporation document for a country. Shared by the
 * primary-ensure path and the split-off path; callers set `isPrimaryNationalCorporation`
 * / `assignedSectorTypes` / `name` to taste.
 */
export function buildNationalCorporationDoc(
  countryId: CountryId,
  overrides: Partial<Corporation> = {},
  preset?: string
): Omit<Corporation, "_id"> {
  const identity = getNationalIdentity(countryId, preset);
  const now = new Date();
  return {
    name: identity.name,
    type: "financial",
    ceoId: new ObjectId(), // placeholder; a National Corporation has no player CEO until appointed
    ceoVacant: true,
    userId: new ObjectId(),
    countryId,
    countryOwnerId: countryId,
    ownershipState: "stateOwned",
    isNationalized: true,
    // Listed on the exchange as a non-tradable state asset (parity with the
    // seeded primary NatCorps), so every National Corporation — primary and
    // split-off — surfaces in the Stock Market. Not tradable/attackable: the
    // `countryOwnerId` flag gates those paths, and index funds exclude it.
    hiddenFromExchange: false,
    isPrivate: false,
    headquartersState: "",
    liquidCapital: 0,
    liquidCurrencyCode:
      preset !== undefined
        ? getSeedCurrencyCode(countryId, preset)
        : COUNTRY_CURRENCY_MAP[countryId],
    marketingBudget: 0,
    marketingStrength: 0,
    logisticsBudget: 0,
    logisticsStrength: 0,
    totalShares: 0,
    boardSeatCount: 3,
    boardOfDirectors: initialBoardSeats(3, 0),
    sharePrice: 1,
    publicFloat: 0,
    shareholders: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/**
 * Returns the country's **primary** National Corporation, creating it if absent
 * (spec §24.1 — one primary + N secondary split-offs). Prefers the corp flagged
 * `isPrimaryNationalCorporation`; falls back to any `{ countryOwnerId }` for
 * pre-backfill safety (the existing seeded SOE), and stamps the primary flag +
 * empty `assignedSectorTypes` ("the remainder") on create.
 *
 * ONE PRIMARY PER COUNTRY IS AN INVARIANT, not a preference. This read — like
 * the sovereign bond issuer lookup and the State Enterprises panel — takes a
 * single document, so with two flagged corporations it returns whichever the
 * natural order yields and every caller silently routes into it. No tiebreak
 * here can recover the right answer, because nothing on the document says which
 * of the two the country means. The invariant is therefore enforced where it can
 * be broken: `mergeNationalCorporations` in `country/mergeCountry.ts` folds the
 * absorbed state's primary into the survivor's when one country absorbs another.
 * Violating it shows up as inconsistent ownership state.
 */
export async function ensurePrimaryNationalCorporation(
  db: Db,
  countryId: CountryId
): Promise<Corporation> {
  const corps = corporationsCollection(db);

  const primary = await corps
    .find({ countryOwnerId: countryId, isPrimaryNationalCorporation: true })
    .sort({ _id: 1 })
    .limit(1)
    .next();
  if (primary) return primary;

  // Pre-backfill fallback: an existing seeded NatCorp not yet flagged primary.
  const legacy = await corps.find({ countryOwnerId: countryId }).sort({ _id: 1 }).limit(1).next();
  if (legacy) return legacy;

  return withSessionDb(db, async (db) => {
    const state = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { preset: 1, worldEpochId: 1 } }
    );
    if (!state) throw new Error("National Corporation creation requires an initialized world");
    // The world row is the shared creation barrier, including when no issuer exists.
    const barrier = await gameStateCollection(db).updateOne(
      { _id: "current", worldEpochId: state.worldEpochId ?? { $exists: false } },
      { $inc: { economicCommandRevision: 1 } }
    );
    if (barrier.matchedCount !== 1)
      throw new Error("World changed during national issuer creation");
    const existing = await corporationsCollection(db)
      .find({ countryOwnerId: countryId })
      .sort({ isPrimaryNationalCorporation: -1, _id: 1 })
      .limit(1)
      .next();
    if (existing) return existing;
    return createPrimaryNationalCorporation(db, countryId, state.preset);
  });
}

async function createPrimaryNationalCorporation(
  db: Db,
  countryId: CountryId,
  worldPreset?: string | null
): Promise<Corporation> {
  const corps = corporationsCollection(db);
  const gameState = { preset: worldPreset };

  const preset =
    gameState?.preset && gameState.preset.trim().length > 0
      ? gameState.preset
      : DEFAULT_SEED_PRESET;
  const doc = buildNationalCorporationDoc(
    countryId,
    {
      isPrimaryNationalCorporation: true,
      assignedSectorTypes: [],
      liquidCurrencyCode: getSeedCurrencyCode(countryId, preset),
    },
    preset
  );
  const result = await corps.insertOne(doc as Corporation);
  return { ...(doc as Corporation), _id: result.insertedId };
}

/**
 * Resolve which National Corporation a given sector type routes to in a country:
 * the secondary split-off whose `assignedSectorTypes` includes the type, else
 * the primary (which holds the remainder). Used by every nationalization so
 * future takings of a split-off type land in the right corp (spec §24.1).
 */
export async function resolveNationalCorporationForSector(
  db: Db,
  countryId: CountryId,
  sectorType: CorporationType
): Promise<Corporation> {
  const operatingSectorType = sectorType;
  const secondary = await corporationsCollection(db).findOne({
    countryOwnerId: countryId,
    assignedSectorTypes: operatingSectorType,
  });
  if (secondary) return secondary;
  return ensurePrimaryNationalCorporation(db, countryId);
}
