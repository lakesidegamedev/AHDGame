import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { loadCorporationDefenceContracts } from "./corporationDefenceContracts";

const CORP_ID = new ObjectId();
const SECTOR_ID = new ObjectId();

function stubDb(opts: {
  contracts: Record<string, unknown>[];
  sectors?: Record<string, unknown>[];
  corp?: Record<string, unknown> | null;
  /** Live commodity book. Empty leaves every recipe at its nominal input share. */
  commodityPrices?: Record<string, unknown>[];
  /** Open requirements the ministry is posting for this corporation's country. */
  board?: Record<string, unknown>[];
}): Db {
  return {
    collection: (name: string) => {
      if (name === "defenceContracts") {
        return {
          find: () => ({ sort: () => ({ toArray: async () => opts.contracts }) }),
        };
      }
      if (name === "defenceBoardOffers") {
        return { find: () => ({ sort: () => ({ toArray: async () => opts.board ?? [] }) }) };
      }
      if (name === "corporateSectors") {
        return { find: () => ({ toArray: async () => opts.sectors ?? [] }) };
      }
      if (name === "commodityPrices") {
        // The order book quotes each contract's break-even at LIVE input prices now, so the
        // query reads the price book once. An empty book leaves the nominal recipe share.
        return { find: () => ({ toArray: async () => opts.commodityPrices ?? [] }) };
      }
      return { findOne: async () => opts.corp ?? null };
    },
  } as unknown as Db;
}

const contract = (over: Record<string, unknown> = {}) => ({
  _id: new ObjectId(),
  countryId: "US",
  corporationId: CORP_ID,
  sectorId: SECTOR_ID,
  component: "ground",
  lotsOrdered: 100,
  lotsDelivered: 40,
  pricePerLot: 1_000,
  status: "active",
  ...over,
});

const sector = (over: Record<string, unknown> = {}) => ({
  _id: SECTOR_ID,
  strategyId: "munitions",
  revenue: 10_000_000,
  ...over,
});

describe("loadCorporationDefenceContracts", () => {
  it("reports nothing for a corporation with no contracts", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({ contracts: [], corp: { unlockedTechNodeIds: [] } }),
      CORP_ID,
      1953,
      0
    );
    expect(v.contracts).toEqual([]);
    expect(v.totalEarned).toBe(0);
  });

  it("reports what each contract has earned so far", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({ contracts: [contract({ amountPaid: 40_000 })], sectors: [sector()], corp: {} }),
      CORP_ID,
      1953,
      0
    );
    expect(v.contracts[0].earned).toBe(40_000);
    expect(v.totalEarned).toBe(40_000);
  });

  it("projects what the plant will deliver next turn", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({ contracts: [contract()], sectors: [sector()], corp: {} }),
      CORP_ID,
      1953,
      0
    );
    expect(v.contracts[0].projectedLotsPerTurn).toBeGreaterThan(0);
    expect(v.contracts[0].plantLabel).toBe("this plant");
  });

  // The deadline and the fee were stored on the contract but never surfaced, so a CEO could
  // only learn an order was late when it settled.
  it("carries the deadline and forecasts the lateness it would cost", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [contract({ dueTurn: 2, deliveryWindowTurns: 8 })],
        sectors: [sector()],
        corp: {},
      }),
      CORP_ID,
      1953,
      10
    );
    const row = v.contracts[0];
    expect(row.dueTurn).toBe(2);
    expect(row.deliveryWindowTurns).toBe(8);
    expect(row.deadlineForecast?.projectedTurn).toBeGreaterThan(2);
    expect(row.deadlineForecast?.lateTurns).toBeGreaterThan(0);
    expect(row.deadlineForecast?.lateFee).toBeGreaterThan(0);
  });

  it("reports the fee a completed late order actually settled", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [
          contract({
            status: "complete",
            lotsDelivered: 100,
            dueTurn: 5,
            completedTurn: 8,
            lateFee: 120,
            lateFeePaid: true,
          }),
        ],
        sectors: [sector()],
        corp: {},
      }),
      CORP_ID,
      1953,
      10
    );
    const row = v.contracts[0];
    expect(row.lateFee).toBe(120);
    expect(row.lateFeePaid).toBe(true);
    expect(row.completedTurn).toBe(8);
    expect(row.deadlineForecast).toBeUndefined();
  });

  it("names the contracted plant so a CEO can tell which works the order is on", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [contract()],
        sectors: [sector({ stateId: "SEE", displayName: "Woolwich Arsenal" })],
        corp: {},
      }),
      CORP_ID,
      1953,
      0
    );
    expect(v.contracts[0].plantLabel).toBe("Woolwich Arsenal");
  });

  it("marks an overseas plant with its host country", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [contract({ countryId: "UK" })],
        sectors: [sector({ stateId: "GR_ATT", countryId: "GR" })],
        corp: {},
      }),
      CORP_ID,
      1953,
      0
    );
    expect(v.contracts[0].plantLabel).toBe("GR_ATT (GR)");
  });

  // A re-tooled line cannot deliver against a contract frozen to another component, so
  // projecting output for it would promise deliveries that will never arrive.
  it("projects nothing once the plant has been re-tooled off the component", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [contract()],
        sectors: [sector({ strategyId: "naval_systems" })],
        corp: {},
      }),
      CORP_ID,
      1953,
      0
    );
    expect(v.contracts[0].projectedLotsPerTurn).toBe(0);
  });

  it("projects nothing for a closed contract", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [contract({ status: "cancelled" })],
        sectors: [sector()],
        corp: {},
      }),
      CORP_ID,
      1953,
      0
    );
    expect(v.contracts[0].projectedLotsPerTurn).toBe(0);
  });

  it("still counts what a closed contract earned before it closed", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [contract({ status: "complete", lotsDelivered: 100, amountPaid: 100_000 })],
        sectors: [sector()],
        corp: {},
      }),
      CORP_ID,
      1953,
      0
    );
    expect(v.totalEarned).toBe(100_000);
  });

  it("does not show a stale carry reason on a completed contract", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [
          contract({
            status: "complete",
            lotsDelivered: 100,
            carryReason: "appropriation_short",
            carryReasonTurn: 290,
          }),
        ],
        sectors: [sector()],
        corp: {},
      }),
      CORP_ID,
      1953,
      0
    );

    expect(v.contracts[0].carryReason).toBeUndefined();
    expect(v.contracts[0].carryReasonText).toBeUndefined();
  });

  it("still explains why an active contract is carrying output", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [contract({ carryReason: "appropriation_short", carryReasonTurn: 290 })],
        sectors: [sector()],
        corp: {},
      }),
      CORP_ID,
      1953,
      0
    );

    expect(v.contracts[0].carryReason).toBe("appropriation_short");
    expect(v.contracts[0].carryReasonText).toContain("appropriation");
  });

  it("survives a sector that has since been deleted", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({ contracts: [contract()], sectors: [], corp: {} }),
      CORP_ID,
      1953,
      0
    );
    expect(v.contracts[0].projectedLotsPerTurn).toBe(0);
  });

  it("reports the grade ceiling the corporation's research affords", async () => {
    const none = await loadCorporationDefenceContracts(
      stubDb({ contracts: [], corp: { unlockedTechNodeIds: [] } }),
      CORP_ID,
      1953,
      0
    );
    expect(none.gradeCeiling).toBe(0);

    const researched = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [],
        corp: {
          unlockedTechNodeIds: ["defense-1940-1", "defense-1950-1"],
          techDecadeLane: { "1940": "sector", "1950": "sector" },
        },
      }),
      CORP_ID,
      1953,
      0
    );
    expect(researched.gradeCeiling).toBeGreaterThan(0);
  });

  it("counts the turns left to answer a posting from the current turn", async () => {
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: [],
        corp: {},
        board: [
          {
            _id: new ObjectId(),
            countryId: "US",
            name: "M48 Patton",
            component: "ground",
            grade: 1,
            lots: 4,
            pricePerLot: 1_000,
            windowTurns: 6,
            minStanding: 0,
            basis: "deficit",
            note: "Medium tank battalion",
            postedTurn: 10,
            expiresTurn: 18,
            status: "open",
          },
        ],
      }),
      CORP_ID,
      1953,
      11
    );

    expect(v.board[0].turnsLeft).toBe(7);
  });

  // The board must stay a market: one supplier holding the ceiling is offered nothing more,
  // even though its plants and standing would otherwise qualify.
  it("stops a supplier that already holds the board order cap", async () => {
    const held = Array.from({ length: 6 }, () =>
      contract({ boardOfferId: new ObjectId().toHexString(), status: "active" })
    );
    const v = await loadCorporationDefenceContracts(
      stubDb({
        contracts: held,
        sectors: [sector()],
        corp: { countryId: "US" },
        board: [
          {
            _id: new ObjectId(),
            countryId: "US",
            name: "M48 Patton",
            component: "ground",
            grade: 0,
            lots: 4,
            pricePerLot: 1_000,
            windowTurns: 6,
            minStanding: 0,
            basis: "deficit",
            note: "Medium tank battalion",
            postedTurn: 10,
            expiresTurn: 18,
            status: "open",
          },
        ],
      }),
      CORP_ID,
      1953,
      11
    );

    expect(v.liveBoardOrders).toBe(6);
    expect(v.boardOrderCap).toBe(6);
    expect(v.board[0].eligible).toBe(false);
    expect(v.board[0].ineligibleReason).toContain("board orders");
  });
});
