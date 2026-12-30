import { beforeEach, describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type {
  BargainingCampaign,
  CollectiveAgreement,
  Corporation,
  CorporateSector,
  Union,
} from "@/lib/db/types";
import type { NPP } from "@/lib/db/types/npp";
import { processNppUnionBehavior } from "./nppUnionBehavior";
import {
  openBargainingCampaignFromLiveConditions,
  persistBargainingCounters,
  persistBargainingSettlement,
  persistUnionBargainingEscalation,
} from "@/lib/unions/commands/bargaining";

vi.mock("@/lib/unions/commands/bargaining", () => ({
  bargainingMacroInputs: vi.fn().mockResolvedValue({ laborTightness: 50, lawSupport: 50 }),
  costOfLivingByState: vi.fn().mockResolvedValue(new Map()),
  loadBargainingLastEnded: vi.fn().mockResolvedValue(new Map()),
  openBargainingCampaignFromLiveConditions: vi.fn().mockResolvedValue({ ok: true, status: 200 }),
  persistBargainingCounters: vi.fn().mockResolvedValue(0),
  persistBargainingMediationAction: vi.fn().mockResolvedValue({ ok: true, status: 200 }),
  persistBargainingSettlement: vi.fn().mockResolvedValue({ ok: true, status: 200 }),
  persistUnionBargainingEscalation: vi.fn().mockResolvedValue({ ok: true, status: 200 }),
}));

let nppAutonomyLevel: "off" | "v3" = "v3";

vi.mock("@/lib/nppAutonomy/featureFlag", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/nppAutonomy/featureFlag")>();
  return {
    ...actual,
    getNppAutonomyLevel: vi.fn().mockImplementation(async () => nppAutonomyLevel),
  };
});

function makeUnion(countryId: string, overrides: Partial<Union> = {}): Union {
  return {
    _id: new ObjectId(),
    countryId,
    sectorType: "manufacturing",
    name: "Test Union",
    ownerId: null,
    treasury: 0,
    lastCalledStrikeTurn: null,
    demandedWageLevel: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Union;
}

/** A militant NPP: ambition/stubbornness both 80 → militancy 0.8, well past every gate (0.35/0.55). */
function makeMilitantNpp(countryId: string): NPP {
  return {
    _id: new ObjectId(),
    countryId,
    name: "Test NPP",
    homeState: "X",
    personality: { loyalty: 50, ambition: 80, stubbornness: 80 },
    generatedAt: new Date(),
    retiredAt: null,
  } as unknown as NPP;
}

/**
 * Minimal fake `unions`/`npps`/`corporateSectors`/`corporations` collections.
 * `bulkWrite` actually applies $set/$unset back onto the backing arrays, like
 * a real DB would, so multi-call sequencing (election, then demand-clearing)
 * composes the same way it does in production instead of only inspecting the
 * raw ops.
 */
function mockDb({
  unions,
  npps,
  sectors = [],
  corporations = [],
  campaigns = [],
  agreements = [],
}: {
  unions: Union[];
  npps: NPP[];
  sectors?: CorporateSector[];
  corporations?: Corporation[];
  campaigns?: BargainingCampaign[];
  agreements?: CollectiveAgreement[];
}) {
  const unionsBulkWrite = vi.fn().mockImplementation(async (ops: unknown[]) => {
    for (const raw of ops as Array<{
      updateOne: { filter: { _id: ObjectId }; update: Record<string, unknown> };
    }>) {
      const { filter, update } = raw.updateOne;
      const union = unions.find((u) => u._id.equals(filter._id));
      if (!union) continue;
      if (update.$set) Object.assign(union, update.$set);
      if (update.$unset) {
        for (const key of Object.keys(update.$unset as Record<string, unknown>)) {
          (union as unknown as Record<string, unknown>)[key] = undefined;
        }
      }
    }
    return {};
  });
  const sectorsFind = vi
    .fn()
    .mockImplementation(() => ({ toArray: () => Promise.resolve(sectors) }));

  const db = {
    collection: (name: string) => {
      if (name === "unions") {
        return {
          find: () => ({ toArray: () => Promise.resolve(unions) }),
          bulkWrite: unionsBulkWrite,
        };
      }
      if (name === "npps") {
        // Real query filters by countryId/retiredAt/_id, the backing array here
        // is small and entirely retiredAt: null, so returning it unfiltered is
        // equivalent for what this test exercises (union-side outcomes).
        return { find: () => ({ toArray: () => Promise.resolve(npps) }) };
      }
      if (name === "corporateSectors") {
        return {
          aggregate: () => ({ toArray: () => Promise.resolve([]) }),
          find: sectorsFind,
          bulkWrite: vi.fn().mockResolvedValue({}),
        };
      }
      if (name === "corporations") {
        return { find: () => ({ toArray: () => Promise.resolve(corporations) }) };
      }
      if (name === "bargainingCampaigns") {
        return { find: () => ({ toArray: () => Promise.resolve(campaigns) }) };
      }
      if (name === "collectiveAgreements") {
        return { find: () => ({ toArray: () => Promise.resolve(agreements) }) };
      }
      throw new Error(`unexpected collection ${name}`);
    },
  } as unknown as Db;

  return { db, unionsBulkWrite, sectorsFind };
}

describe("processNppUnionBehavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(openBargainingCampaignFromLiveConditions).mockResolvedValue({
      ok: true,
      status: 200,
    });
    vi.mocked(persistBargainingCounters).mockResolvedValue(0);
    vi.mocked(persistBargainingSettlement).mockResolvedValue({ ok: true, status: 200 });
    vi.mocked(persistUnionBargainingEscalation).mockResolvedValue({ ok: true, status: 200 });
  });

  it("is a no-op when NPP autonomy is below 'v3'", async () => {
    nppAutonomyLevel = "off";
    const unions = [makeUnion("PL")];
    const npps = [makeMilitantNpp("PL")];
    const { db, unionsBulkWrite } = mockDb({ unions, npps });

    const result = await processNppUnionBehavior(db, 1);

    expect(result.leadersElected).toBe(0);
    expect(unionsBulkWrite).not.toHaveBeenCalled();
    nppAutonomyLevel = "v3"; // reset for subsequent tests
  });

  it("opens one employer-scoped campaign for an organized NPP-led union", async () => {
    const leader = makeMilitantNpp("US");
    const ledUnion = makeUnion("US", {
      ownerId: leader._id,
      ownerType: "npp",
    });
    const corporationId = new ObjectId();
    const sector = {
      _id: new ObjectId(),
      corporationId,
      countryId: "US",
      sectorType: "manufacturing",
      workers: 1000,
      unionization: 65,
      wageLevel: 1,
      profitMargin: 12,
    } as CorporateSector;
    const corporation = {
      _id: corporationId,
      ceoType: "character",
      ceoId: new ObjectId(),
    } as Corporation;
    const { db, sectorsFind } = mockDb({
      unions: [ledUnion],
      npps: [leader],
      sectors: [sector],
      corporations: [corporation],
    });

    const result = await processNppUnionBehavior(db, 10);

    expect(result.campaignsOpened).toBe(1);
    expect(sectorsFind).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        projection: {
          _id: 1,
          corporationId: 1,
          countryId: 1,
          sectorType: 1,
          workers: 1,
          unionization: 1,
          wageLevel: 1,
          profitMargin: 1,
          workerExpectationIndex: 1,
          stateId: 1,
        },
      })
    );
    expect(openBargainingCampaignFromLiveConditions).toHaveBeenCalledWith(
      db,
      ledUnion,
      corporationId.toHexString(),
      expect.objectContaining({
        agreementDurationTurns: 48,
        noStrikeTurns: 24,
      }),
      10,
      // Per-phase read cache shared by every campaign the phase opens (#2690).
      expect.any(Map),
      // Bulk-loaded facts so the opener skips its per-union employer, agreement
      // and cooldown reads (#2690).
      expect.objectContaining({ employerKnownToExist: true, noActiveAgreement: true })
    );
    expect(
      vi.mocked(openBargainingCampaignFromLiveConditions).mock.calls[0][3].wageLevel
    ).toBeGreaterThan(1);
    expect(ledUnion.demandedWageLevel).toBeNull();
  });

  it("does not open a campaign against an employer already paying above the union's claim", async () => {
    const leader = makeMilitantNpp("US");
    const ledUnion = makeUnion("US", {
      ownerId: leader._id,
      ownerType: "npp",
    });
    const lowWageEmployerId = new ObjectId();
    const highWageEmployerId = new ObjectId();
    const lowWageSector = {
      _id: new ObjectId(),
      corporationId: lowWageEmployerId,
      countryId: "US",
      sectorType: "manufacturing",
      workers: 1000,
      unionization: 65,
      wageLevel: 1,
      profitMargin: 12,
    } as CorporateSector;
    const highWageSector = {
      _id: new ObjectId(),
      corporationId: highWageEmployerId,
      countryId: "US",
      sectorType: "manufacturing",
      workers: 1000,
      unionization: 65,
      wageLevel: 1.5,
      profitMargin: 12,
    } as CorporateSector;
    const agreement = {
      unionId: ledUnion._id,
      employerCorporationId: lowWageEmployerId,
      sectorIds: [lowWageSector._id],
      status: "active",
      expiresAtTurn: 50,
    } as CollectiveAgreement;
    const { db } = mockDb({
      unions: [ledUnion],
      npps: [leader],
      sectors: [lowWageSector, highWageSector],
      corporations: [
        {
          _id: lowWageEmployerId,
          ceoType: "character",
          ceoId: new ObjectId(),
        } as Corporation,
        {
          _id: highWageEmployerId,
          ceoType: "character",
          ceoId: new ObjectId(),
        } as Corporation,
      ],
      agreements: [agreement],
    });

    // Union-wide average wage 1.25 gives a 1.45 claim, below this employer's
    // 1.50 wage: there is no gap to bargain over.
    const result = await processNppUnionBehavior(db, 10);

    expect(result.campaignsOpened).toBe(0);
    expect(openBargainingCampaignFromLiveConditions).not.toHaveBeenCalled();
  });

  it("lets an NPP CEO counter a player-led union campaign", async () => {
    const playerUnion = makeUnion("US", {
      ownerId: new ObjectId(),
      ownerType: "character",
    });
    const employerId = new ObjectId();
    const sectorId = new ObjectId();
    const sector = {
      _id: sectorId,
      corporationId: employerId,
      countryId: "US",
      sectorType: "manufacturing",
      workers: 1000,
      unionization: 60,
      wageLevel: 1,
      profitMargin: 10,
    } as CorporateSector;
    const employer = {
      _id: employerId,
      ceoType: "npp",
      ceoId: new ObjectId(),
    } as Corporation;
    const offer = {
      revision: 1,
      proposedBy: "union" as const,
      wageLevel: 1.2,
      agreementDurationTurns: 48,
      noStrikeTurns: 24,
      proposedAtTurn: 1,
      proposedAt: new Date(),
    };
    const campaign = {
      _id: new ObjectId(),
      unionId: playerUnion._id,
      countryId: "US",
      sectorType: "manufacturing",
      employerCorporationId: employerId,
      sectorIds: [sectorId],
      status: "negotiating",
      escalationLevel: "none",
      mandate: {
        coverage: 60,
        grievance: 50,
        laborTightness: 50,
        lawSupport: 50,
        strikeFundRunway: 3,
        support: 60,
        leverage: 60,
        organizedLocalCount: 1,
        totalLocalCount: 1,
      },
      currentOffer: offer,
      offers: [offer],
      startedAtTurn: 1,
      deadlineTurn: 9,
      lastActionTurn: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as BargainingCampaign;
    const { db } = mockDb({
      unions: [playerUnion],
      npps: [],
      sectors: [sector],
      corporations: [employer],
      campaigns: [campaign],
    });

    vi.mocked(persistBargainingCounters).mockResolvedValue(1);
    const result = await processNppUnionBehavior(db, 2);

    expect(result.counteroffersMade).toBe(1);
    expect(persistBargainingCounters).toHaveBeenCalledWith(
      db,
      [{ campaign, proposedBy: "employer", terms: expect.any(Object) }],
      2
    );
    expect(vi.mocked(persistBargainingCounters).mock.calls[0][1][0].terms.wageLevel).toBeLessThan(
      1.2
    );
  });

  it("lets an NPP-led union accept an adequate player CEO counteroffer", async () => {
    const leader = makeMilitantNpp("US");
    const ledUnion = makeUnion("US", {
      ownerId: leader._id,
      ownerType: "npp",
    });
    const employerId = new ObjectId();
    const sectorId = new ObjectId();
    const sector = {
      _id: sectorId,
      corporationId: employerId,
      countryId: "US",
      sectorType: "manufacturing",
      workers: 1000,
      unionization: 60,
      wageLevel: 1,
      profitMargin: 10,
    } as CorporateSector;
    const employer = {
      _id: employerId,
      ceoType: "character",
      ceoId: new ObjectId(),
    } as Corporation;
    const unionOffer = {
      revision: 1,
      proposedBy: "union" as const,
      wageLevel: 1.2,
      agreementDurationTurns: 48,
      noStrikeTurns: 24,
      proposedAtTurn: 1,
      proposedAt: new Date(),
    };
    const employerOffer = {
      ...unionOffer,
      revision: 2,
      proposedBy: "employer" as const,
      wageLevel: 1.2,
      proposedAtTurn: 2,
    };
    const campaign = {
      _id: new ObjectId(),
      unionId: ledUnion._id,
      countryId: "US",
      sectorType: "manufacturing",
      employerCorporationId: employerId,
      sectorIds: [sectorId],
      status: "negotiating",
      escalationLevel: "none",
      mandate: {
        coverage: 60,
        grievance: 50,
        laborTightness: 50,
        lawSupport: 50,
        strikeFundRunway: 3,
        support: 60,
        leverage: 60,
        organizedLocalCount: 1,
        totalLocalCount: 1,
      },
      currentOffer: employerOffer,
      offers: [unionOffer, employerOffer],
      startedAtTurn: 1,
      deadlineTurn: 9,
      lastActionTurn: 2,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as BargainingCampaign;
    const { db } = mockDb({
      unions: [ledUnion],
      npps: [leader],
      sectors: [sector],
      corporations: [employer],
      campaigns: [campaign],
    });

    const result = await processNppUnionBehavior(db, 3);

    expect(result.agreementsSettled).toBe(1);
    expect(persistBargainingSettlement).toHaveBeenCalledWith(db, campaign, "union", 3);
  });

  it("does not reopen an employer while an active agreement covers it", async () => {
    const leader = makeMilitantNpp("US");
    const ledUnion = makeUnion("US", {
      ownerId: leader._id,
      ownerType: "npp",
    });
    const employerId = new ObjectId();
    const sectorId = new ObjectId();
    const sector = {
      _id: sectorId,
      corporationId: employerId,
      countryId: "US",
      sectorType: "manufacturing",
      workers: 1000,
      unionization: 60,
      wageLevel: 1,
    } as CorporateSector;
    const agreement = {
      unionId: ledUnion._id,
      employerCorporationId: employerId,
      sectorIds: [sectorId],
      status: "active",
      expiresAtTurn: 50,
    } as CollectiveAgreement;
    const { db } = mockDb({
      unions: [ledUnion],
      npps: [leader],
      sectors: [sector],
      corporations: [{ _id: employerId } as Corporation],
      agreements: [agreement],
    });

    const result = await processNppUnionBehavior(db, 10);

    expect(result.campaignsOpened).toBe(0);
    expect(openBargainingCampaignFromLiveConditions).not.toHaveBeenCalled();
  });

  it("routes NPP industrial action through the shared escalation service", async () => {
    const leader = makeMilitantNpp("US");
    const ledUnion = makeUnion("US", {
      ownerId: leader._id,
      ownerType: "npp",
      treasury: 10_000,
    });
    const employerId = new ObjectId();
    const sectorId = new ObjectId();
    const sector = {
      _id: sectorId,
      corporationId: employerId,
      countryId: "US",
      sectorType: "manufacturing",
      workers: 1000,
      unionization: 70,
      wageLevel: 1,
      profitMargin: 12,
    } as CorporateSector;
    const employer = {
      _id: employerId,
      ceoType: "character",
      ceoId: new ObjectId(),
    } as Corporation;
    const offer = {
      revision: 1,
      proposedBy: "union" as const,
      wageLevel: 1.2,
      agreementDurationTurns: 48,
      noStrikeTurns: 24,
      proposedAtTurn: 1,
      proposedAt: new Date(),
    };
    const campaign = {
      _id: new ObjectId(),
      unionId: ledUnion._id,
      countryId: "US",
      sectorType: "manufacturing",
      employerCorporationId: employerId,
      sectorIds: [sectorId],
      status: "dispute",
      escalationLevel: "none",
      mandate: {
        coverage: 70,
        grievance: 50,
        laborTightness: 50,
        lawSupport: 50,
        strikeFundRunway: 3,
        support: 70,
        leverage: 65,
        organizedLocalCount: 1,
        totalLocalCount: 1,
      },
      currentOffer: offer,
      offers: [offer],
      startedAtTurn: 1,
      deadlineTurn: 9,
      disputeStartedAtTurn: 1,
      lastActionTurn: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as BargainingCampaign;
    const { db } = mockDb({
      unions: [ledUnion],
      npps: [leader],
      sectors: [sector],
      corporations: [employer],
      campaigns: [campaign],
    });

    const result = await processNppUnionBehavior(db, 3);

    expect(result.disputesEscalated).toBe(1);
    // The phase's read cache is shared with escalation, so a country's macro
    // inputs and a state set's cost of living are read once per phase.
    expect(persistUnionBargainingEscalation).toHaveBeenCalledWith(
      db,
      ledUnion,
      campaign,
      3,
      expect.any(Map)
    );
  });

  it("vacates a retired NPP leader instead of leaving the union inert", async () => {
    const ledUnion = makeUnion("US", {
      ownerId: new ObjectId(),
      ownerType: "npp",
    });
    const { db, unionsBulkWrite } = mockDb({ unions: [ledUnion], npps: [] });

    await processNppUnionBehavior(db, 10);

    expect(unionsBulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: { _id: ledUnion._id, ownerId: expect.any(ObjectId), ownerType: "npp" },
            update: {
              $set: { ownerId: null, updatedAt: expect.any(Date) },
              $unset: { ownerType: "" },
            },
          },
        },
      ],
      { ordered: false }
    );
  });
});
