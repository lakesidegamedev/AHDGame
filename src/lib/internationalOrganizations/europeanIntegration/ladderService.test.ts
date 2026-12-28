import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { validateBillProvisions } from "@/lib/congress/billProposal";
import { applyLegislationEffect } from "@/lib/legislationEffects";
import { loadWorldFlags } from "@/lib/world/loadWorldFlags";
import { loadIntegrationLadder, reconcileIntegrationLadder } from "./ladderService";
import { TREATY_DECISION_TURNS, type EuropeanTreatyId } from "./rules/integrationLadder";
import type { TreatyAction } from "./rules/treatyDecisions";

const clock = vi.hoisted(() => ({ turn: 2 }));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn(async () => clock.turn) }));

let store: ReturnType<typeof createInMemoryDb>;
let db: Db;

async function atTurn(turn: number) {
  clock.turn = turn;
  await db
    .collection("gameState")
    .updateOne({ _id: "current" as never }, { $set: { currentTurn: turn } });
}

async function enact(
  countryId: "FR" | "DE" | "IT",
  treaty: EuropeanTreatyId,
  action: TreatyAction
) {
  const bill = {
    _id: new ObjectId(),
    countryId,
    stateId: `${countryId.toLowerCase()}_national`,
    provisions: [{ type: "european_treaty" as const, treaty, action }],
  };
  await applyLegislationEffect(db, bill);
  return bill;
}

const ladder = async () => (await loadIntegrationLadder(db))!.ladder;

beforeEach(() => {
  store = createInMemoryDb();
  db = store as unknown as Db;
  clock.turn = 2;
  store.seed("gameState", [
    { _id: "current", preset: "1953-default", startingYear: 1953, currentTurn: 2 },
  ]);
  store.seed(
    "macroCountries",
    ["BE", "NL", "LU"].map((id) => ({
      _id: id,
      entityId: id,
      stability: 0.8,
      fiscalCapacity: 0.6,
      tradeExposure: 0.7,
      economicSystem: "market",
    }))
  );
});

describe("stored treaty ladder", () => {
  it("brings the defence treaty into force from laws and background governments", async () => {
    await enact("FR", "defence_community", "ratify");
    await enact("DE", "defence_community", "ratify");
    expect(await reconcileIntegrationLadder(db, 3)).toBe(true);
    expect((await ladder()).defence_community?.status).toBe("open");
    await enact("IT", "defence_community", "ratify");
    const treaty = (await ladder()).defence_community!;
    expect(treaty.status).toBe("in_force");
    expect(treaty.parties).toHaveLength(6);
  });

  it("lets one parliament sink a treaty that needs everyone", async () => {
    await enact("FR", "defence_community", "reject");
    expect((await ladder()).defence_community?.status).toBe("failed");
  });

  it("applies a replayed law once", async () => {
    const bill = await enact("FR", "defence_community", "ratify");
    const before = store.collection("gameState").docs[0]!.europeanLadder;
    await applyLegislationEffect(db, bill);
    expect(store.collection("gameState").docs[0]!.europeanLadder).toEqual(before);
  });

  it("closes a treaty nobody finished answering", async () => {
    await reconcileIntegrationLadder(db, TREATY_DECISION_TURNS);
    expect((await ladder()).defence_community?.status).toBe("failed");
  });

  it("accepts only bills the country can act on, and offers the same choices in the form", async () => {
    const check = (country: "FR" | "UK", treaty: string, action: string) =>
      validateBillProvisions(
        db,
        [{ type: "european_treaty", treaty, action }],
        "foreign policy",
        country
      ).then((result) => result.ok);
    expect(await check("FR", "defence_community", "ratify")).toBe(true);
    expect(await check("UK", "defence_community", "ratify")).toBe(false);
    expect(await check("FR", "economic_community", "propose")).toBe(false);
    expect(await check("FR", "maastricht", "ratify")).toBe(false);
    expect(await check("FR", "unknown", "ratify")).toBe(false);
    await atTurn(48);
    expect(await check("FR", "economic_community", "propose")).toBe(true);
    const { europeanTreatyOptions } = await loadWorldFlags(db);
    expect(europeanTreatyOptions.FR).toContainEqual({
      treaty: "economic_community",
      action: "propose",
    });
    expect(europeanTreatyOptions.UK).toBeUndefined();
  });

  it("stays out of worlds that already have their European institutions", async () => {
    await db
      .collection("gameState")
      .updateOne({ _id: "current" as never }, { $set: { preset: "2027-default" } });
    expect(await loadIntegrationLadder(db)).toBeNull();
    expect(await reconcileIntegrationLadder(db, 500)).toBe(false);
    expect(store.collection("gameState").docs[0]!.europeanLadder).toBeUndefined();
  });
});
