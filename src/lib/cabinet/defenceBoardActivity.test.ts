import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { loadRecentBoardActivity } from "./defenceBoardActivity";

const CORPORATION_ID = new ObjectId();
const CONTRACT_ID = new ObjectId();

function stubDb(input: {
  offers: Record<string, unknown>[];
  corporations?: Record<string, unknown>[];
  contracts?: Record<string, unknown>[];
}): Db {
  return {
    collection: (name: string) => {
      if (name === "defenceBoardOffers") {
        return {
          find: () => ({
            sort: () => ({ limit: () => ({ toArray: async () => input.offers }) }),
          }),
        };
      }
      if (name === "corporations") {
        return { find: () => ({ toArray: async () => input.corporations ?? [] }) };
      }
      if (name === "defenceContracts") {
        return { find: () => ({ toArray: async () => input.contracts ?? [] }) };
      }
      return {};
    },
  } as unknown as Db;
}

const offer = (over: Record<string, unknown> = {}) => ({
  _id: new ObjectId(),
  countryId: "US",
  programmeId: "m48-paton",
  name: "M48 Patton",
  component: "ground",
  grade: 1,
  lots: 4,
  pricePerLot: 1_000,
  windowTurns: 8,
  minStanding: 0,
  basis: "deficit",
  note: "Medium tank battalion",
  postedTurn: 4,
  expiresTurn: 12,
  status: "taken",
  takenBy: CORPORATION_ID,
  takenTurn: 6,
  contractId: CONTRACT_ID,
  ...over,
});

const contract = (over: Record<string, unknown> = {}) => ({
  _id: CONTRACT_ID,
  status: "complete",
  dueTurn: 10,
  completedTurn: 9,
  lateFee: 0,
  ...over,
});

const corporation = { _id: CORPORATION_ID, name: "Uralvagon Industrial" };

describe("loadRecentBoardActivity", () => {
  it("names the corporation that signed and reports an on-time delivery", async () => {
    const [row] = await loadRecentBoardActivity(
      stubDb({ offers: [offer()], corporations: [corporation], contracts: [contract()] }),
      "US",
      12
    );
    expect(row.corporationName).toBe("Uralvagon Industrial");
    expect(row.signedTurn).toBe(6);
    expect(row.outcome).toBe("delivered");
    expect(row.completedTurn).toBe(9);
    expect(row.lateTurns).toBe(0);
  });

  // The fee is the ministry's own record of the delivery, not a recomputation.
  it("reports how late a completed order was and the fee it paid", async () => {
    const [row] = await loadRecentBoardActivity(
      stubDb({
        offers: [offer()],
        corporations: [corporation],
        contracts: [contract({ completedTurn: 13, lateFee: 240 })],
      }),
      "US",
      14
    );
    expect(row.outcome).toBe("delivered-late");
    expect(row.lateTurns).toBe(3);
    expect(row.lateFee).toBe(240);
  });

  it("flags a live order that is already past its deadline and carries any charged fee", async () => {
    const [row] = await loadRecentBoardActivity(
      stubDb({
        offers: [offer()],
        corporations: [corporation],
        contracts: [contract({ status: "active", completedTurn: undefined, lateFee: 160 })],
      }),
      "US",
      13
    );
    expect(row.outcome).toBe("overdue");
    expect(row.lateTurns).toBe(3);
    expect(row.lateFee).toBe(160);
  });

  it("shows a withdrawn posting as one nobody signed", async () => {
    const [row] = await loadRecentBoardActivity(
      stubDb({
        offers: [
          offer({
            status: "expired",
            takenBy: undefined,
            takenTurn: undefined,
            contractId: undefined,
          }),
        ],
      }),
      "US",
      13
    );
    expect(row.outcome).toBe("expired");
    expect(row.corporationName).toBeUndefined();
  });

  it("keeps a cancelled order distinct from a late one while surfacing prior fees", async () => {
    const [row] = await loadRecentBoardActivity(
      stubDb({
        offers: [offer()],
        corporations: [corporation],
        contracts: [
          contract({
            status: "cancelled",
            completedTurn: undefined,
            dueTurn: undefined,
            lateFee: 240,
          }),
        ],
      }),
      "US",
      13
    );
    expect(row.outcome).toBe("cancelled");
    expect(row.lateTurns).toBeUndefined();
    expect(row.lateFee).toBe(240);
  });
});
