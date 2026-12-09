import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";

const mocks = vi.hoisted(() => ({
  head: vi.fn(),
  state: vi.fn(),
  preset: vi.fn(),
  formation: vi.fn(),
  officials: vi.fn(),
  legacy: vi.fn(),
  session: vi.fn(),
}));
vi.mock("@/lib/api/headOfGovernment", () => ({ getHeadOfGovernmentCharacterId: mocks.head }));
vi.mock("@/lib/countryState", () => ({ getCountryState: mocks.state }));
vi.mock("@/lib/db/collections/gameState", () => ({ getGameStatePreset: mocks.preset }));
vi.mock("@/lib/db/collections/governmentFormation", () => ({
  getGovernmentFormationsCollection: mocks.formation,
}));
vi.mock("@/lib/db/repositories/electedOfficials", () => ({
  electedOfficialsCollection: mocks.officials,
}));
vi.mock("@/lib/db/repositories/parliamentaryGovernments", () => ({
  parliamentaryGovernmentsCollection: mocks.legacy,
}));
vi.mock("@/lib/db/sessionDb", () => ({ boundSession: mocks.session }));
import { fenceDirectiveHead } from "./headFence";

const db = {} as Db;
const head = new ObjectId();
const seat = new ObjectId();
const updateOne = vi.fn();
const findOne = vi.fn();

describe("directive head fence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.head.mockResolvedValue(head);
    mocks.state.mockResolvedValue({ governmentType: "presidential" });
    mocks.session.mockReturnValue({});
    mocks.officials.mockReturnValue({ findOne, updateOne });
    mocks.formation.mockReturnValue({ findOne, updateOne });
    findOne.mockResolvedValue({ _id: seat, characterId: head });
    updateOne.mockResolvedValue({ matchedCount: 1 });
  });
  it("fences the actual presidential office within the transaction", async () => {
    expect(await fenceDirectiveHead(db, "US", head)).toMatchObject({
      source: "president",
      officeId: seat.toString(),
    });
    expect(updateOne).toHaveBeenCalledWith(
      { _id: seat, characterId: head },
      { $inc: { directiveRevision: 1 } }
    );
  });
  it("refuses an outsider or a seat that changes before the fence", async () => {
    expect(await fenceDirectiveHead(db, "US", new ObjectId())).toBeNull();
    updateOne.mockResolvedValue({ matchedCount: 0 });
    expect(await fenceDirectiveHead(db, "US", head)).toBeNull();
  });
  it("pins the parliamentary cycle", async () => {
    mocks.state.mockResolvedValue({ governmentType: "parliamentary" });
    findOne.mockResolvedValue({ _id: "UK", pmCharacterId: head, cycle: 3, formedAt: null });
    expect(await fenceDirectiveHead(db, "UK", head)).toMatchObject({
      source: "formation",
      cycle: 3,
    });
  });
  it("reads the current term without changing it for the private list", async () => {
    mocks.session.mockReturnValue(undefined);
    expect(await fenceDirectiveHead(db, "US", head, false)).toMatchObject({
      source: "president",
      officeId: seat.toString(),
    });
    expect(updateOne).not.toHaveBeenCalled();
  });
});
