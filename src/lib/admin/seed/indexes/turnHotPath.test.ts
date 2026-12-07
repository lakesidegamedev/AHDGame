import type { Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";

const { ensureIndexMock } = vi.hoisted(() => ({ ensureIndexMock: vi.fn() }));
vi.mock("./helpers", () => ({ ensureIndex: ensureIndexMock }));

import { seedTurnHotPathIndexes } from "./turnHotPath";

describe("seedTurnHotPathIndexes", () => {
  it("indexes the latest share orders within a status", async () => {
    const db = {} as Db;
    await seedTurnHotPathIndexes(db, vi.fn());

    expect(ensureIndexMock).toHaveBeenCalledWith(
      db,
      "shareOrders",
      { status: 1, updatedAt: -1 },
      { name: "shareOrders_status_updatedAt" },
      expect.any(Function)
    );
  });

  it("indexes pending and accrued transfer pricing assessments", async () => {
    ensureIndexMock.mockClear();
    const db = {} as Db;
    await seedTurnHotPathIndexes(db, vi.fn());

    expect(ensureIndexMock).toHaveBeenCalledWith(
      db,
      "supplyAgreements",
      { transferPricingPendingAssessment: 1 },
      {
        name: "supplyAgreements_transferPricingPendingAssessment",
        partialFilterExpression: { transferPricingPendingAssessment: { $exists: true } },
      },
      expect.any(Function)
    );
    expect(ensureIndexMock).toHaveBeenCalledWith(
      db,
      "supplyAgreements",
      { transferPricingExposureAnchor: 1 },
      {
        name: "supplyAgreements_transferPricingExposureAnchor",
        partialFilterExpression: { transferPricingExposureAnchor: { $gte: 1 } },
      },
      expect.any(Function)
    );
  });
});
