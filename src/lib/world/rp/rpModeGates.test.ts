const ratifyCharterMock = vi.fn().mockResolvedValue({ partyId: "1" });
vi.mock("@/lib/charters/ratifyCharter", () => ({
  ratifyCharter: (...args: unknown[]) => ratifyCharterMock(...args),
}));
vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (db: unknown, work: (db: unknown) => unknown) => work(db),
  afterCommit: (_db: unknown, work: () => unknown) => work(),
  boundSession: () => undefined,
}));
import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import {
  clampStatesRequired,
  draftCharter,
  requiredCharterFounders,
} from "@/lib/charters/draftCharter";

function makeCharterDb(opts: {
  regionMode?: "full" | "rp";
  founderIds: ObjectId[];
  countryId?: string;
  homeState?: string;
  activeHumanPlayers?: number;
  liveStateCount?: number;
}) {
  const countryId = opts.countryId ?? "UK";
  const homeState = opts.homeState ?? "UK_ALL";
  const founderCharacters = opts.founderIds.map((cid) => ({
    _id: cid,
    userId: new ObjectId(),
    countryId,
    homeState,
  }));
  const insertOne = vi.fn().mockResolvedValue({ insertedId: new ObjectId() });
  const collection = vi.fn().mockImplementation((name: string) => {
    if (name === "characters") {
      return {
        countDocuments: vi
          .fn()
          .mockResolvedValue(opts.activeHumanPlayers ?? (opts.regionMode === "rp" ? 2 : 3)),
        find: () => ({
          project: () => ({
            toArray: vi.fn().mockResolvedValue(founderCharacters),
          }),
        }),
      };
    }
    if (name === "states") {
      return {
        countDocuments: vi.fn().mockResolvedValue(opts.liveStateCount ?? 1),
      };
    }
    if (name === "politicalParties") {
      return { findOne: vi.fn().mockResolvedValue(null) };
    }
    if (name === "partyCharters") {
      return { findOne: vi.fn().mockResolvedValue(null), insertOne };
    }
    if (name === "gameState") {
      return {
        findOne: vi.fn().mockResolvedValue({
          _id: "current",
          currentTurn: 10,
          ...(opts.regionMode ? { regionMode: opts.regionMode } : {}),
        }),
      };
    }
    if (name === "countryGameStates") {
      return {
        find: () => ({
          toArray: vi.fn().mockResolvedValue([{ _id: countryId, enabledForPlayers: true }]),
        }),
      };
    }
    return {};
  });
  return { db: { collection } as unknown as Db, insertOne };
}

describe("RP charter founder requirements", () => {
  it("requires 2 founders in RP mode, 1 in a 1-player RP nation, and 3 in full mode", () => {
    expect(requiredCharterFounders({ regionMode: "rp" })).toEqual({
      min: 2,
      max: 2,
      required: 2,
    });
    expect(requiredCharterFounders({ regionMode: "rp", activeHumanPlayers: 1 })).toEqual({
      min: 1,
      max: 1,
      required: 1,
    });
    expect(requiredCharterFounders({ regionMode: "full" })).toEqual({
      min: 3,
      max: 3,
      required: 3,
    });
    expect(requiredCharterFounders({})).toEqual({
      min: 3,
      max: 3,
      required: 3,
    });
  });

  it("accepts a 1-founder charter in RP mode when only 1 active human player is in the country", async () => {
    ratifyCharterMock.mockClear();
    const founderIds = [new ObjectId()];
    const { db, insertOne } = makeCharterDb({
      regionMode: "rp",
      founderIds,
      activeHumanPlayers: 1,
      liveStateCount: 1,
    });
    const result = await draftCharter(
      {
        countryId: "UK",
        proposedName: "Solo Civic",
        proposedAbbr: "SCL",
        platform: { economic: 0, social: 0 },
        foundersCharacterIds: founderIds,
        proposedBy: founderIds[0]!,
      },
      db
    );
    expect(result.ok).toBe(true);
    expect(insertOne).toHaveBeenCalledTimes(1);
    expect(ratifyCharterMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a 2-founder charter in a 1-player RP nation with founders-not-1", async () => {
    const founderIds = [new ObjectId(), new ObjectId()];
    const { db } = makeCharterDb({
      regionMode: "rp",
      founderIds,
      activeHumanPlayers: 1,
      liveStateCount: 1,
    });
    const result = await draftCharter(
      {
        countryId: "UK",
        proposedName: "Solo Civic",
        proposedAbbr: "SCL",
        platform: { economic: 0, social: 0 },
        foundersCharacterIds: founderIds,
        proposedBy: founderIds[0]!,
      },
      db
    );
    expect(result).toEqual({ ok: false, reason: "founders-not-1" });
  });

  it("accepts a 2-founder charter when gameState.regionMode === 'rp'", async () => {
    const founderIds = [new ObjectId(), new ObjectId()];
    const { db, insertOne } = makeCharterDb({ regionMode: "rp", founderIds });
    const result = await draftCharter(
      {
        countryId: "UK",
        proposedName: "Civic Reform",
        proposedAbbr: "CRF",
        platform: { economic: 0, social: 0 },
        foundersCharacterIds: founderIds,
        proposedBy: founderIds[0]!,
      },
      db
    );
    expect(result.ok).toBe(true);
    expect(insertOne).toHaveBeenCalledTimes(1);
    expect(insertOne.mock.calls[0]![0]!.foundersCharacterIds).toHaveLength(2);
  });

  it("rejects a 3-founder charter in RP mode with founders-not-2", async () => {
    const founderIds = [new ObjectId(), new ObjectId(), new ObjectId()];
    const { db } = makeCharterDb({ regionMode: "rp", founderIds });
    const result = await draftCharter(
      {
        countryId: "UK",
        proposedName: "Civic Reform",
        proposedAbbr: "CRF",
        platform: { economic: 0, social: 0 },
        foundersCharacterIds: founderIds,
        proposedBy: founderIds[0]!,
      },
      db
    );
    expect(result).toEqual({ ok: false, reason: "founders-not-2" });
  });

  it("rejects a 2-founder charter in full mode with founders-not-3", async () => {
    const founderIds = [new ObjectId(), new ObjectId()];
    const { db } = makeCharterDb({ regionMode: "full", founderIds });
    const result = await draftCharter(
      {
        countryId: "UK",
        proposedName: "Civic Reform",
        proposedAbbr: "CRF",
        platform: { economic: 0, social: 0 },
        foundersCharacterIds: founderIds,
        proposedBy: founderIds[0]!,
      },
      db
    );
    expect(result).toEqual({ ok: false, reason: "founders-not-3" });
  });
});

describe("statesRequired clamping", () => {
  it("clamps party creation statesRequired to the live country region count", () => {
    expect(clampStatesRequired(5, 1)).toBe(1);
    expect(clampStatesRequired(5, 4)).toBe(4);
    expect(clampStatesRequired(3, 50)).toBe(3);
    expect(clampStatesRequired(3, 0)).toBe(3);
  });
});
