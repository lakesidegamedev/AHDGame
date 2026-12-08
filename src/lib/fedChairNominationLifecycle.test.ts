import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/gameState", () => ({ getGameState: vi.fn(async () => ({ currentTurn: 10 })) }));
vi.mock("@/lib/cabinet/officeCompatibility", () => ({
  getIncompatibleOfficeHolders: vi.fn(async () => new Set()),
}));
vi.mock("@/lib/elections/executiveOffice", () => ({
  getExecutiveCharacterIds: vi.fn(async () => new Set()),
  isExecutiveOffice: vi.fn((office: { type?: string } | null) => office?.type === "president"),
  getExecutiveOfficeKeys: vi.fn(() => new Set(["president", "vicePresident"])),
}));
vi.mock("@/lib/congress/governmentVoteBreakdown", () => {
  const computeCabinetNominationTally = vi.fn();
  return {
    computeCabinetNominationTally,
    computeCabinetNominationTallies: vi.fn(
      async (_db, _country, nominations) =>
        new Map(
          await Promise.all(
            nominations.map(async (nom: { _id: ObjectId }) => [
              nom._id.toString(),
              await computeCabinetNominationTally(),
            ])
          )
        )
    ),
  };
});
vi.mock("@/lib/notifications", () => ({ createNotifications: vi.fn(async () => {}) }));
import { getDb } from "@/lib/mongodb";
import { computeCabinetNominationTally } from "@/lib/congress/governmentVoteBreakdown";
import { processFomcNominationLifecycle } from "./fomcNominationLifecycle";
import { respondFedChair } from "./centralBank/respondFedChair";

const nominee = new ObjectId();
const user = new ObjectId();
const id = new ObjectId();
const fixture = () => {
  const f = createTransactionalMemoryDb();
  f.memory.seed("gameState", [{ _id: "current", isProcessing: false, currentTurn: 10 }]);
  f.memory.seed("characters", [{ _id: nominee, userId: user, countryId: "US" }]);
  f.memory.seed("users", [{ _id: user, activeCharacterId: nominee }]);
  f.memory.seed("centralBanks", [
    {
      _id: "US",
      countryId: "US",
      chairNominationId: id,
      fomcBoard: [
        {
          seatId: "seat-1",
          isChair: true,
          occupantType: "vacant",
          characterId: null,
          nppId: null,
          appointedAtTurn: null,
        },
      ],
    },
  ]);
  f.memory.seed("fomcNominations", [
    {
      _id: id,
      countryId: "US",
      bankId: "US",
      seatId: "seat-1",
      makeChair: true,
      status: "active",
      votingEndsOnTurn: 10,
      nomineeCharacterId: nominee,
      nomineeNppId: null,
      occupantType: "player",
      nomineeName: "Nominee",
      proposedByPresidentId: new ObjectId(),
      votes: {},
      chairAppointment: { seatId: "seat-1", occupantId: null, appointedAtTurn: null },
    },
  ]);
  f.memory.seed("electedOfficials", []);
  vi.mocked(getDb).mockResolvedValue(f.db);
  return f;
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(computeCabinetNominationTally).mockResolvedValue({
    votesFor: 2,
    votesAgainst: 1,
    votesAbstain: 0,
  } as never);
});
it("awaits acceptance after Senate confirmation, without seating", async () => {
  const f = fixture();
  const result = await processFomcNominationLifecycle(new Date());
  expect(result.confirmed).toBe(1);
  expect(f.memory.collection("fomcNominations").docs[0].status).toBe("awaiting_choice");
  expect(f.memory.collection("centralBanks").docs[0].chairCharacterId).toBeUndefined();
  expect(f.memory.collection("centralBanks").docs[0].chairSelectionPending).toMatchObject({
    characterId: nominee,
    fomcNominationId: id,
  });
});
it("rejects tied votes and frees the chair nomination slot", async () => {
  const f = fixture();
  vi.mocked(computeCabinetNominationTally).mockResolvedValue({
    votesFor: 1,
    votesAgainst: 1,
    votesAbstain: 0,
  } as never);
  expect((await processFomcNominationLifecycle(new Date())).rejected).toBe(1);
  expect(f.memory.collection("centralBanks").docs[0].chairNominationId).toBeNull();
});
it("rejects a stale seat or retired character instead of seating", async () => {
  const f = fixture();
  f.memory.collection("users").docs[0].activeCharacterId = new ObjectId();
  expect((await processFomcNominationLifecycle(new Date())).rejected).toBe(1);
  expect(f.memory.collection("centralBanks").docs[0].chairSelectionPending).toBeUndefined();
});
it("seats an eligible NPP only after confirmation and clears the old mirror", async () => {
  const f = fixture();
  const npp = new ObjectId();
  f.memory.seed("npps", [{ _id: npp, countryId: "US", retiredAt: null }]);
  Object.assign(f.memory.collection("fomcNominations").docs[0], {
    nomineeCharacterId: null,
    nomineeNppId: npp,
    occupantType: "npp",
    alignment: "hawk",
  });
  Object.assign(f.memory.collection("centralBanks").docs[0], {
    chairCharacterId: new ObjectId(),
    chairCharacterName: "Old",
  });
  expect((await processFomcNominationLifecycle(new Date())).confirmed).toBe(1);
  const bank = f.memory.collection("centralBanks").docs[0];
  expect(bank.chairMode).toBe("npp");
  expect(bank.chairCharacterId).toBeNull();
  expect(bank.chairNppId).toEqual(npp);
});
it("resolves a nomination only once when runners overlap", async () => {
  const f = fixture();
  const results = await Promise.all([
    processFomcNominationLifecycle(new Date()),
    processFomcNominationLifecycle(new Date()),
  ]);
  expect(results.reduce((sum, result) => sum + result.confirmed, 0)).toBe(1);
  expect(f.memory.collection("fomcNominations").docs[0].status).toBe("awaiting_choice");
});

it("installs a confirmed player on acceptance and safely replays their response", async () => {
  const f = fixture();
  await processFomcNominationLifecycle(new Date());
  expect((await respondFedChair(f.db, nominee, true, new Date(), 10)).ok).toBe(true);
  expect((await respondFedChair(f.db, nominee, true, new Date(), 10)).ok).toBe(true);
  const bank = f.memory.collection("centralBanks").docs[0];
  expect(bank.chairCharacterId).toEqual(nominee);
  expect(bank.chairNominationId).toBeNull();
  expect(f.memory.collection("fomcNominations").docs[0].status).toBe("confirmed");
});
it.each(["president", "cabinet"])(
  "rejects an NPP who becomes %s before confirmation",
  async (office) => {
    const f = fixture();
    const npp = new ObjectId();
    f.memory.seed("npps", [{ _id: npp, countryId: "US", retiredAt: null, currentOffice: null }]);
    Object.assign(f.memory.collection("fomcNominations").docs[0], {
      nomineeCharacterId: null,
      nomineeNppId: npp,
      occupantType: "npp",
      alignment: "hawk",
    });
    if (office === "president")
      f.memory.seed("electedOfficials", [
        { _id: new ObjectId(), countryId: "US", officeType: "president", nppId: npp },
      ]);
    else f.memory.seed("cabinetMembers", [{ _id: new ObjectId(), countryId: "US", nppId: npp }]);
    expect((await processFomcNominationLifecycle(new Date())).rejected).toBe(1);
    expect(f.memory.collection("centralBanks").docs[0].chairNppId).toBeUndefined();
  }
);
it("rejects a nominee seated on another committee seat before confirmation", async () => {
  const f = fixture();
  const bank = f.memory.collection("centralBanks").docs[0];
  const board = bank.fomcBoard as Array<Record<string, unknown>>;
  board.push({ seatId: "seat-2", isChair: false, occupantType: "player", characterId: nominee });
  expect((await processFomcNominationLifecycle(new Date())).rejected).toBe(1);
  expect(bank.chairSelectionPending).toBeUndefined();
});
