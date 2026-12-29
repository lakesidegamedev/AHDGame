import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { AuthUser } from "@/lib/auth";
import type { Character } from "@/lib/db/types/character";
import type { Bill } from "@/lib/db/types/legislation";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { performNationalBillAction } from "./nationalBillActions";

vi.mock("@/lib/gameState", () => {
  const read = vi.fn().mockResolvedValue({ currentTurn: 10 });
  return { getGameState: read, getGameStateCore: read };
});
vi.mock("@/lib/countries/runtimeOffices", async () => {
  const { COUNTRY_CONFIGS } = await import("@/lib/constants/countries");
  return { loadRuntimeCountryOffices: vi.fn().mockResolvedValue({ config: COUNTRY_CONFIGS.US }) };
});
vi.mock("@/lib/turn/billLifecycle/lifecycleHelpers", () => ({ notifyBillsVoteOpen: vi.fn() }));

describe("atomic floor decisions", () => {
  it("allows only one of concurrent opening and denial and preserves a terminal denial", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const id = new ObjectId();
    const leader = new ObjectId();
    const bill = {
      _id: id,
      countryId: "US",
      floorLeadershipGate: true,
      status: "proposed",
      originChamber: "house",
      currentChamber: "house",
      votes: {},
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
    } as Bill;
    const character = { _id: leader, countryId: "US" } as Character;
    const authUser = { userId: new ObjectId().toString(), isAdmin: false } as AuthUser;
    memory.seed("bills", [{ ...bill }]);
    memory.seed("congressLeaders", [
      { _id: new ObjectId(), role: "speaker_of_the_house", characterId: leader },
    ]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId: "US",
        officeType: "house",
        characterId: leader,
        seatsHeld: 1,
      },
    ]);
    const decide = (action: "open_floor_vote" | "decline_floor_vote") =>
      performNationalBillAction(db, {
        authUser,
        character,
        bill,
        countryId: "US",
        input: { action },
      });
    const results = await Promise.all([decide("decline_floor_vote"), decide("open_floor_vote")]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await db.collection("bills").findOne({ _id: id })).toMatchObject({
      status: "floor_denied",
      floorDenial: { chamber: "house", leaderId: leader },
    });
  });

  it("rejects the House majority leader when the Speaker holds the chair", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const id = new ObjectId();
    const leader = new ObjectId();
    const speaker = new ObjectId();
    const bill = {
      _id: id,
      countryId: "US",
      floorLeadershipGate: true,
      status: "proposed",
      originChamber: "house",
      currentChamber: "house",
      votes: {},
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
    } as Bill;
    const character = { _id: leader, countryId: "US" } as Character;
    const authUser = { userId: new ObjectId().toString(), isAdmin: false } as AuthUser;
    memory.seed("bills", [{ ...bill }]);
    memory.seed("congressLeaders", [
      { _id: new ObjectId(), role: "speaker_of_the_house", characterId: speaker },
      { _id: new ObjectId(), role: "majority_leader_house", characterId: leader },
    ]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId: "US",
        officeType: "house",
        characterId: speaker,
        seatsHeld: 1,
      },
      {
        _id: new ObjectId(),
        countryId: "US",
        officeType: "house",
        characterId: leader,
        seatsHeld: 1,
      },
    ]);
    const result = await performNationalBillAction(db, {
      authUser,
      character,
      bill,
      countryId: "US",
      input: { action: "open_floor_vote" },
    });
    expect(result.status).toBe(403);
    expect((await db.collection("bills").findOne({ _id: id }))?.status).toBe("proposed");
  });
});
