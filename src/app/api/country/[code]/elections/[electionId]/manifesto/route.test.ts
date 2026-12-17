import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const { getDbMock, requireHumanSessionMock, upsertManifestoDraftMock, saveLockedManifestoMock } =
  vi.hoisted(() => ({
    getDbMock: vi.fn(),
    requireHumanSessionMock: vi.fn(),
    upsertManifestoDraftMock: vi.fn(),
    saveLockedManifestoMock: vi.fn(),
  }));

vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: async () => ({ currentTurn: 10, effectiveNow: new Date("2026-01-02T00:00:00Z") }),
  hasGameTimePassed: (date: Date, clock: { effectiveNow: Date }) => date <= clock.effectiveNow,
}));
vi.mock("@/lib/mongodb", () => ({ getDb: getDbMock }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireHumanSessionWithCharacter: requireHumanSessionMock,
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/db/collections/manifestos", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/db/collections/manifestos")>();
  return {
    ...original,
    upsertManifestoDraft: upsertManifestoDraftMock,
    saveLockedManifesto: saveLockedManifestoMock,
  };
});

import * as route from "./route";
import { manifestoCampaignId } from "@/lib/elections/manifestos/campaignId";
import { pledgeCatalogFor } from "@/lib/countries/uk/manifesto/pledgeCatalog";

const ELECTION_ID = new ObjectId();
const CHARACTER_ID = new ObjectId();
const PLEDGES = pledgeCatalogFor("UK")
  .slice(0, 3)
  .map((e) => e.id);

function fakeDb(
  party: { sequentialId: number; name: string } | null,
  election: {
    _id: ObjectId;
    countryId: string;
    electionType?: string;
    status?: string;
    endTurn?: number;
    primaryEndTurn?: number;
    primaryEndTime?: Date;
  } = { _id: ELECTION_ID, countryId: "UK" }
) {
  return {
    collection: vi.fn((name: string) => {
      if (name === "elections") {
        return { findOne: vi.fn().mockResolvedValue(election) };
      }
      if (name === "politicalParties") return { findOne: vi.fn().mockResolvedValue(party) };
      throw new Error(`unexpected collection ${name}`);
    }),
  };
}

function post(body: Record<string, unknown>) {
  return new Request(`http://localhost/api/country/uk/elections/${ELECTION_ID}/manifesto`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = {
  params: Promise.resolve({ code: "uk", electionId: String(ELECTION_ID) }),
};

async function postManifesto(body: Record<string, unknown>) {
  const res = await route.POST(post(body), params);
  if (!res) throw new Error("POST returned no response");
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  requireHumanSessionMock.mockResolvedValue({
    ok: true,
    user: { character: { _id: CHARACTER_ID, userId: new ObjectId() } },
  });
  upsertManifestoDraftMock.mockResolvedValue(true);
  saveLockedManifestoMock.mockResolvedValue({ ok: true });
});

describe("/api/country/[code]/elections/[electionId]/manifesto", () => {
  it("serves no GET", () => {
    expect("GET" in route).toBe(false);
  });

  it("saves a party leader's draft", async () => {
    getDbMock.mockResolvedValue(fakeDb({ sequentialId: 1, name: "Labour" }));

    const res = await postManifesto({ pledges: PLEDGES, action: "save" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, locked: false });
    expect(upsertManifestoDraftMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        countryId: "UK",
        electionId: ELECTION_ID,
        party: "1",
        pledges: PLEDGES.map((id) => ({ catalogEntryId: id })),
      })
    );
    expect(saveLockedManifestoMock).not.toHaveBeenCalled();
  });

  it("locks when asked", async () => {
    getDbMock.mockResolvedValue(fakeDb({ sequentialId: 1, name: "Labour" }));

    const res = await postManifesto({ pledges: PLEDGES, action: "lock" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, locked: true });
    expect(upsertManifestoDraftMock).not.toHaveBeenCalled();
    expect(saveLockedManifestoMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ pledges: PLEDGES.map((id) => ({ catalogEntryId: id })) }),
      expect.any(Set)
    );
  });

  it("refuses a caller who chairs no party", async () => {
    getDbMock.mockResolvedValue(fakeDb(null));

    const res = await postManifesto({ pledges: PLEDGES, action: "save" });

    expect(res.status).toBe(403);
    expect(upsertManifestoDraftMock).not.toHaveBeenCalled();
  });

  it("rejects a pledge that is not in the catalog", async () => {
    getDbMock.mockResolvedValue(fakeDb({ sequentialId: 1, name: "Labour" }));

    const res = await postManifesto({ pledges: ["not.a.pledge"], action: "save" });

    expect(res.status).toBe(400);
    expect(upsertManifestoDraftMock).not.toHaveBeenCalled();
  });

  it("files a single Canadian federal manifesto across regional races", async () => {
    const election = {
      _id: ELECTION_ID,
      countryId: "CA",
      electionType: "caCommons",
      status: "active",
      endTurn: 40,
      primaryEndTurn: 20,
    };
    getDbMock.mockResolvedValue(fakeDb({ sequentialId: 2, name: "Liberals" }, election));
    const pledges = pledgeCatalogFor("CA")
      .slice(0, 3)
      .map(({ id }) => id);
    const res = await route.POST(post({ pledges }), {
      params: Promise.resolve({ code: "ca", electionId: String(ELECTION_ID) }),
    });
    expect(res?.status).toBe(200);
    expect(upsertManifestoDraftMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ countryId: "CA", electionId: manifestoCampaignId("CA", election) })
    );
  });

  it("closes filings at the legacy date-based presidential deadline", async () => {
    getDbMock.mockResolvedValue(
      fakeDb(
        { sequentialId: 1, name: "Republicans" },
        {
          _id: ELECTION_ID,
          countryId: "US",
          electionType: "president",
          status: "active",
          primaryEndTime: new Date("2026-01-01T00:00:00Z"),
        }
      )
    );
    const res = await route.POST(post({ pledges: [] }), {
      params: Promise.resolve({ code: "us", electionId: String(ELECTION_ID) }),
    });
    expect(res?.status).toBe(409);
    expect(upsertManifestoDraftMock).not.toHaveBeenCalled();
  });
});
