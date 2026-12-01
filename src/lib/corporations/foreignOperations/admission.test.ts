import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { boundSession } from "@/lib/db/sessionDb";
import { loadForeignOperationsControllers } from "../foreignOperationsControlLoader";
import {
  activeForeignOperationsRestrictions,
  activeForeignOperationsRestrictionsForMarkets,
} from "./store";
import { foreignOperationBlocked, foreignAcquisitionBlocked } from "./admission";

vi.mock("@/lib/db/sessionDb", () => ({ boundSession: vi.fn() }));
vi.mock("../foreignOperationsControlLoader", () => ({ loadForeignOperationsControllers: vi.fn() }));
vi.mock("./store", () => ({
  activeForeignOperationsRestrictions: vi.fn(),
  activeForeignOperationsRestrictionsForMarkets: vi.fn(),
}));

const db = {} as Db;
const corp = new ObjectId();
const parent = new ObjectId();
const input = {
  corporationId: corp,
  hostCountryId: "US" as const,
  sectorType: "energy" as const,
  currentTurn: 5,
  change: "new_site" as const,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(boundSession).mockReturnValue({} as never);
});

describe("foreign operation admission", () => {
  it("grandfathers a site without any policy or ownership reads", async () => {
    expect(await foreignOperationBlocked(db, { ...input, change: "existing_site" })).toBe(false);
    expect(activeForeignOperationsRestrictions).not.toHaveBeenCalled();
    expect(loadForeignOperationsControllers).not.toHaveBeenCalled();
  });
  it("does not load control on a policy miss", async () => {
    vi.mocked(activeForeignOperationsRestrictions).mockResolvedValue([]);
    expect(await foreignOperationBlocked(db, input)).toBe(false);
    expect(loadForeignOperationsControllers).not.toHaveBeenCalled();
  });
  it("blocks a current controlled subsidiary under an active restriction", async () => {
    vi.mocked(activeForeignOperationsRestrictions).mockResolvedValue([
      {
        _id: "r",
        hostCountryId: "US",
        sectorType: "energy",
        corporationId: parent,
        createdBy: corp,
        createdTurn: 1,
      },
    ]);
    vi.mocked(loadForeignOperationsControllers).mockResolvedValue(
      new Map([[corp.toString(), [corp.toString(), parent.toString()]]])
    );
    expect(await foreignOperationBlocked(db, input)).toBe(true);
  });
  it("refuses an unfenced mutation", async () => {
    vi.mocked(boundSession).mockReturnValue(undefined);
    await expect(foreignOperationBlocked(db, input)).rejects.toThrow(/fenced transaction/);
    expect(activeForeignOperationsRestrictions).not.toHaveBeenCalled();
  });
  it("checks an acquisition's markets in one policy and control read", async () => {
    vi.mocked(activeForeignOperationsRestrictionsForMarkets).mockResolvedValue([
      {
        _id: "r",
        hostCountryId: "US",
        sectorType: "energy",
        corporationId: parent,
        createdBy: corp,
        createdTurn: 1,
      },
    ]);
    vi.mocked(loadForeignOperationsControllers).mockResolvedValue(
      new Map([[corp.toString(), [corp.toString(), parent.toString()]]])
    );
    const markets = [
      { hostCountryId: "US" as const, sectorType: "energy" as const },
      { hostCountryId: "UK" as const, sectorType: "retail" as const },
    ];
    expect(
      await foreignAcquisitionBlocked(db, { corporationId: corp, markets, currentTurn: 5 })
    ).toBe(true);
    expect(activeForeignOperationsRestrictionsForMarkets).toHaveBeenCalledOnce();
    expect(loadForeignOperationsControllers).toHaveBeenCalledOnce();
  });
});
