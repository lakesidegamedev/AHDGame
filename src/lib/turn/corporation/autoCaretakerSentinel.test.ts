import { describe, expect, it, vi, beforeEach } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import type { CorporationLookups } from "./types";

const h = vi.hoisted(() => {
  const NPP_ID = "6afa31da7baab47c87a89be7";
  return {
    NPP_ID,
    installCaretakerForVacantCorp: vi.fn(async () => {}),
    reseatStrandedCaretaker: vi.fn(async () => {}),
  };
});

vi.mock("@/lib/nppAutonomy/featureFlag", () => ({ nppAutonomyAtLeast: async () => true }));
vi.mock("@/lib/nppAutonomy/engineVersion", () => ({
  NPP_ENGINE_6_LEVEL: "v6",
  NPP_ENGINE_LEVEL: "v7",
}));
vi.mock("@/lib/corporations/caretakerCeo", () => ({
  corporationLane: () => undefined,
  gatherCaretakerAffiliations: async () => [
    { countryId: "CN", freeNpps: [{ id: h.NPP_ID, name: "NPP" }] },
  ],
  pickCaretakerNpp: () => h.NPP_ID,
  installCaretakerForVacantCorp: h.installCaretakerForVacantCorp,
  reseatStrandedCaretaker: h.reseatStrandedCaretaker,
}));

import { installCaretakersForVacantCorps } from "./autoCaretakerVacantCorps";

const SYSTEM_USER_ID = "000000000000000000000000";

function vacantCorp(userId: ObjectId): Corporation {
  return {
    _id: new ObjectId(),
    name: "PetroChina",
    countryId: "CN",
    ceoId: undefined,
    ceoType: "character",
    ceoVacant: true,
    userId,
  } as unknown as Corporation;
}

function run(corp: Corporation) {
  const lookups = { corporations: [corp] } as unknown as CorporationLookups;
  return installCaretakersForVacantCorps({} as Db, lookups, { turn: 500, now: new Date() });
}

describe("installCaretakersForVacantCorps owner stash", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes no caretaker stash for a corp held only by the system sentinel", async () => {
    // The same-turn snapshot is what the rest of the turn reads, so a sentinel
    // owner must not leave a stash there either.
    const corp = vacantCorp(new ObjectId(SYSTEM_USER_ID));
    await run(corp);
    expect(h.installCaretakerForVacantCorp).toHaveBeenCalledTimes(1);
    expect(corp.ceoType).toBe("npp");
    expect(corp.ceoVacant).toBe(false);
    expect(corp.caretakerCeo).toBeUndefined();
  });

  it("keeps the reclaim stash for a corp with a real owner", async () => {
    const owner = new ObjectId();
    const corp = vacantCorp(owner);
    await run(corp);
    expect(h.installCaretakerForVacantCorp).toHaveBeenCalledTimes(1);
    expect(corp.caretakerCeo?.underlyingUserId).toBe(owner);
    expect(corp.caretakerCeo?.appointmentSource).toBe("vacancy");
  });
});
