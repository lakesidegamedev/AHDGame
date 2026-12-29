import { describe, it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { MergerReview } from "@/lib/db/types/mergerReview";
import type { HorizontalReviewBasis } from "@/lib/mechanicalLaws/guards";

vi.mock("@/lib/db/sessionDb", () => ({ afterCommit: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));
vi.mock("./authority", () => ({ resolveMergerAuthority: vi.fn() }));
vi.mock("@/lib/gameState", () => {
  const read = vi.fn();
  return { getGameState: read, getGameStateCore: read };
});
vi.mock("@/lib/economy/queries/commandEconomyMarketGate", () => ({
  loadCommandEconomyBlockedCountries: vi.fn(),
}));
vi.mock("../reservedCorporateHoldings", () => ({ loadReservedCorporatePositions: vi.fn() }));

import { loadReservedCorporatePositions } from "../reservedCorporateHoldings";
import {
  crossOwnershipReviewId,
  loadCrossOwnershipReviewSummary,
  summarizeCrossOwnershipReview,
} from "./crossOwnership";

const BUYER = new ObjectId("6afb28fff2d559ce85b3b606");
const TARGET = new ObjectId("6afb815af2d559ce85b3bd60");

const BASIS: HorizontalReviewBasis = {
  buyerRoot: BUYER.toHexString(),
  targetRoot: TARGET.toHexString(),
  sectorType: "telecommunications",
  buyerMarketShare: 97.4,
  capPercent: 10,
  lawLevel: 2,
};

function makeReview(over: Partial<MergerReview> = {}): MergerReview {
  return {
    _id: crossOwnershipReviewId(BUYER, TARGET),
    acquirerCorporationId: BUYER,
    targetCorporationId: TARGET,
    acquirerName: "Ben Harrison Inc",
    targetName: "Finkleshits Industries",
    countryId: "US",
    authoritySeatId: "attorney_general",
    trigger: "crossOwnership",
    leadSectorType: "telecommunications",
    combinedSharePercent: 97.4,
    thresholdPercent: 10,
    lawLevel: 2,
    overlaps: [],
    crossOwnership: {
      maxShares: 285_567,
      totalShares: 1_000_000,
      buyerRoot: BUYER.toHexString(),
      targetRoot: TARGET.toHexString(),
    },
    status: "cleared",
    resolvedBy: "authority",
    openedAtTurn: 740,
    decideByTurn: Number.MAX_SAFE_INTEGER,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

describe("summarizeCrossOwnershipReview", () => {
  it("reports the cleared ceiling and the remaining headroom", () => {
    expect(summarizeCrossOwnershipReview(makeReview(), BASIS, 1_000_000, 214_650)).toEqual({
      status: "cleared",
      resolvedBy: "authority",
      maxShares: 285_567,
      currentShares: 214_650,
      remainingShares: 70_917,
    });
  });

  it("never reports a deadline clearing as usable", () => {
    const review = makeReview({ resolvedBy: "deadline" });
    expect(summarizeCrossOwnershipReview(review, BASIS, 1_000_000, 214_650)).toBeNull();
  });

  it("reports a pending request with its requested maximum", () => {
    const review = makeReview({
      status: "pending",
      resolvedBy: undefined,
      crossOwnership: {
        maxShares: 382_595,
        totalShares: 1_000_000,
        buyerRoot: BUYER.toHexString(),
        targetRoot: TARGET.toHexString(),
      },
    });
    expect(summarizeCrossOwnershipReview(review, BASIS, 1_000_000, 214_650)).toEqual({
      status: "pending",
      resolvedBy: null,
      maxShares: 382_595,
      currentShares: 214_650,
      remainingShares: 0,
    });
  });

  it("reports a blocked request", () => {
    const review = makeReview({ status: "blocked" });
    expect(summarizeCrossOwnershipReview(review, BASIS, 1_000_000, 214_650)?.status).toBe(
      "blocked"
    );
  });

  it("ignores a review whose terms no longer match the current basis", () => {
    expect(
      summarizeCrossOwnershipReview(makeReview({ lawLevel: 3 }), BASIS, 1_000_000, 214_650)
    ).toBeNull();
    expect(
      summarizeCrossOwnershipReview(makeReview({ thresholdPercent: 25 }), BASIS, 1_000_000, 214_650)
    ).toBeNull();
    expect(summarizeCrossOwnershipReview(makeReview(), BASIS, 2_000_000, 214_650)).toBeNull();
  });

  it("clamps remaining headroom at zero when the holding already meets the ceiling", () => {
    expect(
      summarizeCrossOwnershipReview(makeReview(), BASIS, 1_000_000, 300_000)?.remainingShares
    ).toBe(0);
  });

  it("returns null when there is no review", () => {
    expect(summarizeCrossOwnershipReview(null, BASIS, 1_000_000, 214_650)).toBeNull();
  });
});

describe("loadCrossOwnershipReviewSummary", () => {
  it("counts existing shares plus reserved positions and reads the pair's review", async () => {
    const findOne = vi.fn().mockResolvedValue(makeReview());
    const db = {
      collection: vi.fn(() => ({ findOne })),
    } as unknown as Db;
    vi.mocked(loadReservedCorporatePositions).mockResolvedValue([
      { corporationId: BUYER, shares: 500 } as never,
      { corporationId: new ObjectId(), shares: 9_999 } as never,
    ]);

    const summary = await loadCrossOwnershipReviewSummary(db, {
      buyerId: BUYER,
      target: {
        _id: TARGET,
        totalShares: 1_000_000,
        shareholders: [
          { corporationId: BUYER, shares: 214_150 } as never,
          { corporationId: new ObjectId(), shares: 5_000 } as never,
        ],
      },
      basis: BASIS,
    });

    expect(findOne).toHaveBeenCalledWith({
      _id: crossOwnershipReviewId(BUYER, TARGET),
      trigger: "crossOwnership",
    });
    expect(summary).toMatchObject({
      status: "cleared",
      maxShares: 285_567,
      currentShares: 214_650,
      remainingShares: 70_917,
    });
  });
});
