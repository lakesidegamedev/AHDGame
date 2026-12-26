import { beforeEach, describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { resetCorpFxRateCacheForTests } from "@/lib/currency/corporationCapital";
import { listAdvertisingSuppliers } from "./suppliers";

const buyerId = new ObjectId();
const supplierId = new ObjectId();

let capturedPipeline: unknown[] = [];

function supplierDb(): Db {
  const group = {
    _id: supplierId,
    sectors: 7,
    states: ["US-CA", "US-NY"],
    strategies: [
      undefined,
      null,
      "",
      "standard",
      "legacy_broadcast",
      "broadcast_tv",
      "streaming_platform",
    ],
  };
  const supplier = { _id: supplierId, name: "Publisher" };

  return {
    collection: (name: string) => {
      if (name === "corporateSectors") {
        return {
          aggregate: (pipeline: unknown[]) => {
            capturedPipeline = pipeline;
            return { toArray: async () => [group] };
          },
        };
      }
      if (name === "corporations") {
        return {
          find: () => ({ project: () => ({ toArray: async () => [supplier] }) }),
        };
      }
      if (name === "gameState")
        return { findOne: async () => ({ _id: "current", preset: "2019-default" }) };
      if (name === "exchangeRates") {
        return { find: () => ({ toArray: async () => [] }) };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  } as unknown as Db;
}

const buyer = { _id: buyerId } as unknown as Corporation;

beforeEach(() => resetCorpFxRateCacheForTests());

describe("listAdvertisingSuppliers", () => {
  it("keeps sectors with no strategy field in the grouped strategies", async () => {
    await listAdvertisingSuppliers(supplierDb(), buyer, 1991);
    const group = capturedPipeline.find(
      (stage): stage is { $group: Record<string, unknown> } =>
        typeof stage === "object" && stage !== null && "$group" in stage
    );
    expect(group?.$group.strategies).toEqual({ $addToSet: { $ifNull: ["$strategyId", null] } });
  });

  it("lists implicit newspaper suppliers and resolves legacy broadcast at the world year", async () => {
    const beforeTelevision = await listAdvertisingSuppliers(supplierDb(), buyer, 1949);
    expect(beforeTelevision.suppliers).toMatchObject([
      {
        name: "Publisher",
        mediaSectorCount: 7,
        stateCount: 2,
        models: ["Newspaper", "Radio Network"],
      },
    ]);

    resetCorpFxRateCacheForTests();
    const fromTelevisionYear = await listAdvertisingSuppliers(supplierDb(), buyer, 1950);
    expect(fromTelevisionYear.suppliers).toMatchObject([
      {
        name: "Publisher",
        mediaSectorCount: 7,
        stateCount: 2,
        models: ["Newspaper", "Broadcast Television"],
      },
    ]);
  });

  it("includes controlled media subsidiaries even when run by an NPP CEO", async () => {
    const nppSubId = new ObjectId();
    const externalNppId = new ObjectId();
    const db = {
      collection: (name: string) => {
        if (name === "corporateSectors") {
          return {
            aggregate: () => ({
              toArray: async () => [
                { _id: nppSubId, sectors: 2, states: ["US-NY"], strategies: ["newspaper"] },
                { _id: externalNppId, sectors: 3, states: ["US-CA"], strategies: ["newspaper"] },
              ],
            }),
          };
        }
        if (name === "corporations") {
          return {
            find: () => ({
              project: () => ({
                toArray: async () => [
                  {
                    _id: nppSubId,
                    name: "House Media Sub",
                    ceoType: "npp",
                    totalShares: 1000,
                    shareholders: [{ corporationId: buyerId, shares: 800 }],
                  },
                  {
                    _id: externalNppId,
                    name: "Unrelated NPP Media",
                    ceoType: "npp",
                    totalShares: 1000,
                    shareholders: [],
                  },
                ],
              }),
            }),
          };
        }
        if (name === "gameState")
          return { findOne: async () => ({ _id: "current", preset: "2019-default" }) };
        if (name === "exchangeRates") {
          return { find: () => ({ toArray: async () => [] }) };
        }
        throw new Error(`Unexpected collection: ${name}`);
      },
    } as unknown as Db;

    const list = await listAdvertisingSuppliers(db, buyer, 1980);
    expect(list.suppliers).toHaveLength(1);
    expect(list.suppliers[0]).toMatchObject({
      id: nppSubId.toString(),
      name: "House Media Sub",
      isSubsidiary: true,
      hasPlayerCeo: false,
    });
  });
});
