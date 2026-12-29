import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { ElectionCandidate } from "@/lib/db/types/election";
import { createAsyncIterableCursor, createMockDb } from "@/lib/test-utils/mockDb";
import { resolveVpIds } from "./resolveVpIds";

const deputy = new ObjectId();
const mock = createMockDb();
mock.collection("npps").find.mockReturnValue(createAsyncIterableCursor([{ _id: deputy }]));
const db = mock as unknown as Db;
const npp = { isNPP: true, nppId: new ObjectId(), party: "1" } as unknown as ElectionCandidate;

describe("resolveVpIds", () => {
  it.each(["US", "NG", "BR"] as const)("%s gives an NPP winner a deputy", async (countryId) => {
    expect((await resolveVpIds(db, { countryId }, npp)).vpNppId).toEqual(deputy);
  });

  it("seats nobody where the office does not exist", async () => {
    expect(await resolveVpIds(db, { countryId: "FR" }, npp)).toEqual({});
  });

  it("keeps the running mate a player chose", async () => {
    const mate = new ObjectId();
    const player = { isNPP: false, runningMateId: mate } as unknown as ElectionCandidate;
    const result = await resolveVpIds(db, { countryId: "NG" }, player);
    expect(result.vpCharId).toEqual(mate);
    expect(result.vpNppId).toBeUndefined();
  });
});
