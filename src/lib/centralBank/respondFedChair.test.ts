import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";

vi.mock("@/lib/fomcNominationLifecycle", () => ({ installConfirmedSeat: vi.fn(async () => true) }));
vi.mock("@/lib/elections/executiveOffice", () => ({
  getExecutiveCharacterIds: vi.fn(async () => new Set()),
}));
vi.mock("@/lib/cabinet/officeCompatibility", () => ({
  getIncompatibleOfficeHolders: vi.fn(async () => new Set()),
}));
import { installConfirmedSeat } from "@/lib/fomcNominationLifecycle";
import { respondFedChair } from "./respondFedChair";

const nominee = new ObjectId();
const user = new ObjectId();
const id = new ObjectId();
const now = new Date("2026-01-01T00:00:00Z");
const fixture = () => {
  const f = createTransactionalMemoryDb();
  f.memory.seed("gameState", [{ _id: "current", isProcessing: false, currentTurn: 10 }]);
  f.memory.seed("characters", [{ _id: nominee, userId: user, countryId: "US" }]);
  f.memory.seed("users", [{ _id: user, activeCharacterId: nominee }]);
  f.memory.seed("centralBanks", [
    {
      _id: "US",
      chairNominationId: id,
      chairSelectionPending: { characterId: nominee, fomcNominationId: id, proposedAtTurn: 10 },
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
      status: "awaiting_choice",
      nomineeCharacterId: nominee,
      chairAppointment: { seatId: "seat-1", occupantId: null, appointedAtTurn: null },
    },
  ]);
  return f;
};
beforeEach(() => vi.clearAllMocks());
it("seats a confirmed nominee once on concurrent acceptance", async () => {
  const f = fixture();
  const results = await Promise.all([
    respondFedChair(f.db, nominee, true, now, 10),
    respondFedChair(f.db, nominee, true, now, 10),
  ]);
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(installConfirmedSeat).toHaveBeenCalledTimes(1);
  expect(f.memory.collection("fomcNominations").docs[0].status).toBe("confirmed");
});
it("does not seat a stale nominee or replaced chair", async () => {
  const f = fixture();
  f.memory.collection("centralBanks").docs[0].fomcBoard = [
    {
      seatId: "seat-1",
      isChair: true,
      occupantType: "player",
      characterId: new ObjectId(),
      appointedAtTurn: 11,
    },
  ];
  expect((await respondFedChair(f.db, nominee, true, now, 10)).ok).toBe(false);
  expect(installConfirmedSeat).not.toHaveBeenCalled();
});
it("declines without seating and releases the nomination", async () => {
  const f = fixture();
  expect((await respondFedChair(f.db, nominee, false, now, 10)).ok).toBe(true);
  expect(f.memory.collection("fomcNominations").docs[0].status).toBe("withdrawn");
  expect(installConfirmedSeat).not.toHaveBeenCalled();
});
it("refuses an offer after its deadline or during a turn", async () => {
  const f = fixture();
  f.memory.collection("gameState").docs[0].currentTurn = 34;
  expect((await respondFedChair(f.db, nominee, true, now, 10)).ok).toBe(false);
  f.memory.collection("gameState").docs[0].isProcessing = true;
  expect((await respondFedChair(f.db, nominee, true, now, 10)).ok).toBe(false);
  expect(installConfirmedSeat).not.toHaveBeenCalled();
});
