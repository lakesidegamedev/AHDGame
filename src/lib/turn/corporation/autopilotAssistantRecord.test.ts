import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import { recordAutopilotAssistants } from "./autopilotAssistantRecord";

function setup() {
  const db = createInMemoryDb(),
    id = new ObjectId(),
    ceoId = new ObjectId();
  const corp = {
    _id: id,
    ceoId,
    ceoType: "character",
    countryId: "US",
    autopilot: { enabledTurn: 1 },
  } as Corporation;
  const sector = {
    corporationId: id,
    countryId: "US",
    sectorType: "energy",
    revenue: 10,
    profitMargin: 20,
  } as CorporateSector;
  db.seed("corporations", [{ ...corp }]);
  return { db, id, ceoId, corp, sector };
}

describe("autopilot assistant experience", () => {
  it("accepts explicit null owner and caretaker fields while still excluding a real caretaker", async () => {
    const { db, id, corp, sector } = setup();
    const collection = db.collection("corporations");
    await collection.updateOne({ _id: id }, { $set: { countryOwnerId: null, caretakerCeo: null } });
    await recordAutopilotAssistants(
      db as unknown as Db,
      { corporations: [corp], sectorsByCorp: new Map([[id.toString(), [sector]]]) },
      1
    );
    expect((await collection.findOne({ _id: id }))?.autopilotAssistant).toBeTruthy();
    const other = setup();
    await other.db
      .collection("corporations")
      .updateOne(
        { _id: other.id },
        { $set: { caretakerCeo: { underlyingUserId: new ObjectId(), appointedTurn: 1 } } }
      );
    await recordAutopilotAssistants(
      other.db as unknown as Db,
      {
        corporations: [other.corp],
        sectorsByCorp: new Map([[other.id.toString(), [other.sector]]]),
      },
      1
    );
    expect(
      (await other.db.collection("corporations").findOne({ _id: other.id }))?.autopilotAssistant
    ).toBeUndefined();
  });
  it("assigns legacy autopilot staff without changing the CEO and credits once on the normal record cadence", async () => {
    const { db, id, ceoId, corp, sector } = setup();
    const lookups = { corporations: [corp], sectorsByCorp: new Map([[id.toString(), [sector]]]) };
    await recordAutopilotAssistants(db as unknown as Db, lookups, 1);
    const after = await db.collection("corporations").findOne({ _id: id });
    expect(after?.ceoId).toEqual(ceoId);
    const assistant = after?.autopilotAssistant as {
      id: string;
      name: string;
      trackRecord: unknown;
    };
    expect(assistant.name.length).toBeGreaterThan(0);
    const refreshed = { ...lookups, corporations: [after as unknown as Corporation] };
    await recordAutopilotAssistants(db as unknown as Db, refreshed, 48);
    await recordAutopilotAssistants(db as unknown as Db, refreshed, 48);
    const result = await db.collection("corporations").findOne({ _id: id });
    expect(result?.autopilotAssistant).toMatchObject({
      id: assistant.id,
      lastSampleTurn: 48,
      trackRecord: { energy: { turns: 24, lastTurn: 48 } },
    });
  });
});
