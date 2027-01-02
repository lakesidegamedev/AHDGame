import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { crossBorderLendingRefusal } from "./fullEmbargoPairs";

const lane = {
  _id: new ObjectId(),
  sourceCountry: "US",
  targetCountry: "CN",
  commodity: "all",
  direction: "both",
  mode: "block",
  createdTurn: 10,
  expiresTurn: 50,
};

describe("crossBorderLendingRefusal", () => {
  it("blocks loans both ways under full sanctions, and nobody else", async () => {
    const memory = createInMemoryDb();
    memory.seed("tradeEmbargoes", [lane]);
    const db = memory as unknown as Db;
    expect(await crossBorderLendingRefusal(db, "US", "CN", 20)).toMatch(/Full sanctions/);
    expect(await crossBorderLendingRefusal(db, "CN", "US", 20)).toMatch(/Full sanctions/);
    expect(await crossBorderLendingRefusal(db, "US", "UK", 20)).toBeNull();
    expect(await crossBorderLendingRefusal(db, "US", "US", 20)).toBeNull();
    expect(await crossBorderLendingRefusal(db, "US", "CN", 51)).toBeNull();
  });
});
