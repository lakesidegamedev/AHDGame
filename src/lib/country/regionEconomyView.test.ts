import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";
import {
  ATTACK_OWNED_CONTESTED_FRACTION,
  getDominanceAttackEaseMultiplier,
  getUnderdogAttackAmplifier,
} from "@/lib/constants/corporations";
import { calculateAttackCostAnchor } from "@/lib/corporations/marketActionCosts";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/tariffs/ftaOverrides", () => ({
  loadActiveFtaPairs: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/market/featureFlag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/market/featureFlag")>()),
  getMarketSystemModeForDb: vi.fn().mockResolvedValue("legacy"),
}));

import { getDb } from "@/lib/mongodb";
import {
  buildRegionEconomyResponse,
  resetRegionEconomyBaseCacheForTests,
} from "./regionEconomyView";

const INTERNAL_FIELDS = [
  "revenueAnchor",
  "revenueRounded",
  "defenderMarketingStrengthRaw",
  "defenderMarketingStrengthRounded",
  "dominanceAttackMult",
  "hasPersistedPlantLedger",
  "capacityBookAnchor",
  "redactionCorp",
] as const;

function setupRegionDb(databaseName?: string) {
  const db: MockDb = createMockDb();
  if (databaseName !== undefined) {
    (db as MockDb & { databaseName?: string }).databaseName = databaseName;
  }

  const ownerUserId = new ObjectId();
  const ownerCharId = new ObjectId();
  const ownerOtherCharId = new ObjectId();
  const attackerUserId = new ObjectId();
  const attackerCharId = new ObjectId();
  const adminUserId = new ObjectId();
  const modUserId = new ObjectId();

  const privateCorpId = new ObjectId();
  const attackerCorpId = new ObjectId();
  const privateSectorId = new ObjectId();
  const attackerSectorId = new ObjectId();

  db.collection("exchangeRates").find.mockReturnValue({
    toArray: async () => [{ currencyCode: "USD", rate: 1 }],
  });
  db.collection("gameState").findOne.mockResolvedValue({
    _id: "current",
    currentYear: 2020,
    currentTurn: 10,
    worldEpochId: "epoch-1",
  });
  db.collection("gameConfig").findOne.mockResolvedValue({
    _id: "default",
    nppCorpsAttackable: true,
    marketSystemMode: "legacy",
  });
  db.collection("states").findOne.mockResolvedValue({
    _id: "CA",
    countryId: COUNTRY_CONFIGS.US.id,
    name: "California",
    gdp: 1_000_000_000,
  });
  db.collection("states").find.mockReturnValue({
    project: vi.fn().mockReturnValue({ toArray: async () => [] }),
    toArray: async () => [],
  });
  db.collection("stateMetrics").findOne.mockResolvedValue(null);
  db.collection("stateResourceCapacity").findOne.mockResolvedValue(null);
  db.collection("macroMetrics").findOne.mockResolvedValue(null);
  db.collection("crises").find.mockReturnValue({ toArray: async () => [] });
  db.collection("tariffs").find.mockReturnValue({ toArray: async () => [] });
  db.collection("corporateSectors").find.mockReturnValue({
    toArray: async () => [
      {
        _id: privateSectorId,
        corporationId: privateCorpId,
        countryId: COUNTRY_CONFIGS.US.id,
        stateId: "CA",
        sectorType: "extraction",
        revenue: 900_000,
        targetGrowthRate: 1,
        currentGrowthRate: 1,
      },
      {
        _id: attackerSectorId,
        corporationId: attackerCorpId,
        countryId: COUNTRY_CONFIGS.US.id,
        stateId: "CA",
        sectorType: "extraction",
        revenue: 100_000,
        targetGrowthRate: 0,
        currentGrowthRate: 0,
      },
    ],
  });
  db.collection("corporations").find.mockReturnValue({
    project: vi.fn().mockReturnValue({
      toArray: async () => [
        {
          _id: privateCorpId,
          name: "Hidden Holdings",
          ceoId: ownerCharId,
          ceoType: "regular",
          ceoVacant: false,
          userId: ownerUserId,
          isPrivate: true,
          sequentialId: 10,
          marketingStrength: 40,
          countryId: COUNTRY_CONFIGS.US.id,
          liquidCurrencyCode: "USD",
        },
        {
          _id: attackerCorpId,
          name: "Underdog Mining",
          ceoId: attackerCharId,
          ceoType: "regular",
          ceoVacant: false,
          userId: attackerUserId,
          isPrivate: false,
          sequentialId: 11,
          marketingStrength: 60,
          countryId: COUNTRY_CONFIGS.US.id,
          liquidCurrencyCode: "USD",
        },
      ],
    }),
  });
  db.collection("characters").find.mockReturnValue({
    project: vi.fn().mockReturnValue({
      toArray: async () => [
        { _id: ownerCharId, name: "Owner CEO", sequentialId: 1, countryId: COUNTRY_CONFIGS.US.id },
        {
          _id: attackerCharId,
          name: "Attacker CEO",
          sequentialId: 2,
          countryId: COUNTRY_CONFIGS.US.id,
        },
      ],
    }),
  });
  db.collection("imperialCharacters").find.mockReturnValue({
    project: vi.fn().mockReturnValue({ toArray: async () => [] }),
  });

  db.collection("users").findOne.mockImplementation(async (query: { _id?: ObjectId }) => {
    if (query._id?.equals(attackerUserId)) return { _id: attackerUserId };
    if (query._id?.equals(ownerUserId)) return { _id: ownerUserId };
    return null;
  });
  db.collection("characters").findOne.mockImplementation(async (query: { userId?: ObjectId }) => {
    if (query.userId?.equals(attackerUserId)) return { _id: attackerCharId };
    if (query.userId?.equals(ownerUserId)) return { _id: ownerCharId };
    return null;
  });
  db.collection("corporations").findOne.mockImplementation(async (query: { ceoId?: ObjectId }) => {
    if (query.ceoId?.equals(attackerCharId)) {
      return {
        _id: attackerCorpId,
        type: "extraction",
        marketingStrength: 60,
        liquidCapital: 500_000,
        liquidCurrencyCode: "USD",
        splitEscalation: 0,
        countryId: COUNTRY_CONFIGS.US.id,
      };
    }
    if (query.ceoId?.equals(ownerCharId)) {
      return {
        _id: privateCorpId,
        type: "extraction",
        marketingStrength: 40,
        liquidCapital: 500_000,
        liquidCurrencyCode: "USD",
        splitEscalation: 0,
        countryId: COUNTRY_CONFIGS.US.id,
      };
    }
    return null;
  });

  return {
    db,
    ownerUserId,
    ownerCharId,
    ownerOtherCharId,
    attackerUserId,
    attackerCharId,
    adminUserId,
    modUserId,
    privateCorpId,
    attackerCorpId,
  };
}

describe("buildRegionEconomyResponse base snapshot cache and overlay", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("caches base snapshot across viewers, enforces redaction, matches attack preview, and strips internals", async () => {
    const f = setupRegionDb("test-region-cache");
    vi.mocked(getDb).mockResolvedValue(f.db as never);
    resetRegionEconomyBaseCacheForTests(f.db as never);

    const fetchView = async (
      user: {
        userId: string;
        isAdmin?: boolean;
        isModerator?: boolean;
        activeCharacterId?: string;
      } | null,
      modViewRequested = false
    ) => {
      const res = await buildRegionEconomyResponse({
        countryId: COUNTRY_CONFIGS.US.id,
        stateId: "CA",
        user: user as never,
        modViewRequested,
      });
      expect(res.status).toBe(200);
      return res.json();
    };

    const signedOut = await fetchView(null);
    const outsider = await fetchView({
      userId: f.attackerUserId.toString(),
      activeCharacterId: f.attackerCharId.toString(),
    });
    const owner = await fetchView({
      userId: f.ownerUserId.toString(),
      activeCharacterId: f.ownerCharId.toString(),
    });
    const ownerOtherChar = await fetchView({
      userId: f.ownerUserId.toString(),
      activeCharacterId: f.ownerOtherCharId.toString(),
    });
    const admin = await fetchView({ userId: f.adminUserId.toString(), isAdmin: true });
    const modOff = await fetchView({ userId: f.modUserId.toString(), isModerator: true }, false);
    const modOn = await fetchView({ userId: f.modUserId.toString(), isModerator: true }, true);

    // All 7 viewer calls share the single cached base snapshot load:
    // states.findOne once, corporateSectors.find twice (state sectors + national sector mix).
    expect(f.db.collectionMocks.states.findOne).toHaveBeenCalledTimes(1);
    expect(f.db.collectionMocks.corporateSectors.find).toHaveBeenCalledTimes(2);

    const getPrivate = (payload: {
      sectors: Array<{ type: string; owners: Array<Record<string, unknown>> }>;
    }) => {
      const bucket = payload.sectors.find((s) => s.type === "extraction");
      return bucket!.owners.find((o) => o.corporationId === f.privateCorpId.toString())!;
    };

    // Outsiders, signed-out, owner's other character, and mod without modView are redacted.
    for (const view of [signedOut, outsider, ownerOtherChar, modOff]) {
      const row = getPrivate(view);
      expect(row.revenue).toBeNull();
      expect(row.workers).toBeNull();
      expect(row.defenderMarketingStrength).toBeNull();
    }

    // Owner, admin, and moderator with modView see private metrics.
    for (const view of [owner, admin, modOn]) {
      const row = getPrivate(view);
      expect(row.revenue).toBe(900_000);
      expect(typeof row.workers).toBe("number");
      expect(row.defenderMarketingStrength).toBe(40);
    }

    // Verify internal meta fields never leak on any emitted owner row.
    for (const view of [signedOut, outsider, owner, admin, modOn]) {
      const row = getPrivate(view);
      for (const field of INTERNAL_FIELDS) {
        expect(field in row).toBe(false);
      }
    }

    // Verify legacy attack preview reconciles exactly including underdog amplifier.
    const outsiderRow = getPrivate(outsider);
    const expectedDominance = getDominanceAttackEaseMultiplier(90);
    const expectedUnderdog = getUnderdogAttackAmplifier(10, 90);
    const expectedContested =
      900_000 * ATTACK_OWNED_CONTESTED_FRACTION * expectedDominance * expectedUnderdog;
    const expectedCapture = Math.min(
      Math.round(expectedContested * (60 / (60 + 40))),
      Math.floor(900_000) - 1
    );
    expect(outsiderRow.attackCost).toBe(calculateAttackCostAnchor(900_000));
    expect(outsiderRow.attackEstimatedCapture).toBe(expectedCapture);

    // Invalidating sector snapshot cache clears the region economy base cache too.
    invalidateSectorSnapshotCache(f.db as never);
    await fetchView(null);
    expect(f.db.collectionMocks.states.findOne).toHaveBeenCalledTimes(2);
  });

  it("skips caching when db.databaseName is empty or omitted", async () => {
    const f = setupRegionDb("");
    vi.mocked(getDb).mockResolvedValue(f.db as never);

    await buildRegionEconomyResponse({
      countryId: COUNTRY_CONFIGS.US.id,
      stateId: "CA",
      user: null,
      modViewRequested: false,
    });
    await buildRegionEconomyResponse({
      countryId: COUNTRY_CONFIGS.US.id,
      stateId: "CA",
      user: null,
      modViewRequested: false,
    });

    expect(f.db.collectionMocks.states.findOne).toHaveBeenCalledTimes(2);
  });
});
