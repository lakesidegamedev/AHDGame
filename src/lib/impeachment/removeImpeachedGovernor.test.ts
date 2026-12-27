import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { CareerEvent } from "@/lib/db/types/character";
import { removeImpeachedGovernor } from "./removeImpeachedExecutive";

function world() {
  const w = createTransactionalMemoryDb();
  const govId = new ObjectId();
  const seatId = new ObjectId();
  const deputyId = new ObjectId();
  const now = new Date("2026-12-26T08:00:10.834Z");
  w.memory.seed("electedOfficials", [
    {
      _id: seatId,
      countryId: "US",
      officeType: "governor",
      state: "TX",
      characterId: govId,
      characterName: "JB Pritzker",
      party: "1",
      isNPP: false,
      nppId: null,
      electedAt: new Date("2026-12-22T03:00:03.625Z"),
      lieutenantGovernor: {
        holderId: deputyId,
        kind: "character",
        name: "monroe",
        appointedAt: new Date("2026-12-22T12:40:23.003Z"),
      },
    },
  ]);
  w.memory.seed("characters", [
    {
      _id: govId,
      name: "JB Pritzker",
      countryId: "US",
      party: "1",
      currentOffice: { type: "governor", state: "TX" },
      careerHistory: [],
    },
  ]);
  w.memory.seed("cabinetMembers", [
    { countryId: "US", characterId: govId, positionId: "attorney_general" },
  ]);
  w.memory.seed("gameState", [{ _id: "current", currentTurn: 931 }]);
  return { ...w, govId, seatId, now };
}

describe("removeImpeachedGovernor", () => {
  it("records the removal for the state the governor served, not an unlabelled office", async () => {
    const w = world();
    await removeImpeachedGovernor(w.db, "US", "TX", w.govId, w.now);

    const seat = w.memory.collection("electedOfficials").docs[0];
    expect(seat.characterId).toBeNull();
    expect(seat.characterName).toBeUndefined();
    expect(seat.party).toBeUndefined();
    expect(seat.nppId).toBeUndefined();
    expect(seat.electedAt).toBeUndefined();
    expect(seat.lieutenantGovernor).toBeDefined();

    const character = w.memory.collection("characters").docs[0] as {
      currentOffice?: unknown;
      careerHistory?: CareerEvent[];
    };
    expect(character.currentOffice).toEqual({
      type: "usCabinet",
      positionId: "attorney_general",
    });
    const history = character.careerHistory ?? [];
    const event = history[history.length - 1];
    expect(event).toMatchObject({
      type: "removed",
      office: { type: "governor", state: "TX" },
      officeLabel: "Governor of TX",
      party: "1",
      partyCountryId: "US",
    });
  });
});
