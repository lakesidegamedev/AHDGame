import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { applyLegislationEffect } from "@/lib/legislationEffects";
import { imposeCrisisBoycott } from "@/lib/crises/tradeBoycott";
import { loadIntegrationLadder } from "./ladderService";

vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn(async () => 10) }));

let db: Db;

async function leave(countryId: "HU" | "RU") {
  const bill = {
    _id: new ObjectId(),
    countryId,
    stateId: `${countryId.toLowerCase()}_national`,
    provisions: [
      {
        type: "european_treaty" as const,
        treaty: "mutual_assistance" as const,
        action: "leave" as const,
      },
    ],
  };
  await applyLegislationEffect(db, bill);
  return bill;
}

const members = () => db.collection("organizationMemberships").find({ countryId: "HU" }).toArray();
const crises = () => db.collection("crises").find({}).toArray();

beforeEach(() => {
  const store = createInMemoryDb();
  db = store as unknown as Db;
  store.seed("gameState", [
    { _id: "current", preset: "1953-default", startingYear: 1953, currentTurn: 10 },
  ]);
  store.seed(
    "organizationMemberships",
    ["WARSAW_PACT", "COMECON", "UN"].flatMap((organizationId) =>
      ["HU", "RU", "PL"].map((countryId) => ({
        _id: `${organizationId}:${countryId}`,
        organizationId,
        countryId,
      }))
    )
  );
});

describe("leaving Moscow's treaties", () => {
  it("ends the alliance and trade council, and puts the question to both capitals", async () => {
    const bill = await leave("HU");
    expect((await loadIntegrationLadder(db))!.ladder.mutual_assistance?.parties).not.toContain(
      "HU"
    );
    expect((await members()).map((row) => row.organizationId)).toEqual(["UN"]);
    const opened = await crises();
    expect(opened.map((crisis) => crisis.countryIds)).toEqual([["HU"], ["RU"]]);
    expect(opened.every((crisis) => crisis.startTurn === 11)).toBe(true);

    await applyLegislationEffect(db, bill);
    expect(await crises()).toHaveLength(2);
  });

  it("opens no crisis when Moscow itself ends the treaties", async () => {
    await leave("RU");
    expect((await loadIntegrationLadder(db))!.ladder.mutual_assistance?.status).toBe("failed");
    expect(await crises()).toHaveLength(0);
  });

  it("lets Moscow boycott the country once, and not after it has rejoined", async () => {
    const boycott = (targetCountry: "HU" | "PL") =>
      imposeCrisisBoycott(db, {
        crisisId: new ObjectId("0123456789abcdef01234567"),
        characterId: new ObjectId(),
        sourceCountry: "RU",
        targetCountry,
        currentTurn: 12,
        durationTurns: 96,
      });
    await leave("HU");
    await boycott("PL");
    expect(await db.collection("tradeEmbargoes").countDocuments()).toBe(0);
    await boycott("HU");
    await boycott("HU");
    const rows = await db.collection("tradeEmbargoes").find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetCountry: "HU", commodity: "all", expiresTurn: 108 });
  });
});
