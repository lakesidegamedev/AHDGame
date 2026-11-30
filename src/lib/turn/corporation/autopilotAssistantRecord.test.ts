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
  db.seed("corporations", [corp]);
  return { db, id, ceoId, corp, sector };
}

describe("autopilot assistant experience", () => {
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
