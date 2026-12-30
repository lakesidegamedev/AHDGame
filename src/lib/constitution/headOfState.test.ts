import { ObjectId, type Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getCountryState } from "@/lib/countryState";
import { invalidateCachedCountryState } from "@/lib/countryState/cache";
import type { ConstitutionalReformTarget } from "@/lib/db/types/legislation";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { applyConstitutionalReformProvision } from "./constitutionalReform";
import { constitutionalReformContext } from "./constitutionalReformContext";
import { loadReformedStateSummary } from "./headOfState";

vi.mock("@/lib/news", () => ({ createSystemNewsPost: vi.fn().mockResolvedValue(undefined) }));

const memory = () => createInMemoryDb();
let store: ReturnType<typeof memory>;
let db: Db;
const elder = new ObjectId();

async function reform(target: ConstitutionalReformTarget, turn: number) {
  await applyConstitutionalReformProvision(
    db,
    { type: "constitutional_reform", targetGovernmentType: target },
    "UK",
    turn,
    `bill-${turn}`
  );
  invalidateCachedCountryState(db, "UK");
  return getCountryState(db, "UK");
}

beforeEach(() => {
  store = memory();
  db = store as unknown as Db;
  invalidateCachedCountryState(db, "UK");
  store.seed("countryState", [
    {
      _id: "UK",
      countryId: "UK",
      governmentType: "parliamentaryMonarchy",
      rulingPartyId: null,
      opsVoteMultipliers: null,
      hasLeaderConfidenceModel: false,
      reformCooldowns: {},
      popularBoostModifiers: [],
      socialAxisPosition: 3,
    },
  ]);
  store.seed("governmentFormations", [{ _id: "UK", countryId: "UK" }]);
  store.seed("gameState", [{ _id: "current", currentTurn: 100 }]);
  store.seed("npps", [
    {
      _id: new ObjectId(),
      countryId: "UK",
      name: "Minor Figure",
      favorability: 20,
      retiredAt: null,
    },
    { _id: elder, countryId: "UK", name: "Respected Elder", favorability: 80, retiredAt: null },
  ]);
});

describe("head of state after a reform", () => {
  it("gives a parliamentary republic a ceremonial president and shows the royalists", async () => {
    const state = await reform("parliamentaryRepublic", 100);
    expect(state.ceremonialHeadOfState?.name).toBe("Respected Elder");
    const summary = await loadReformedStateSummary(db, state, 100);
    expect(summary?.headOfState?.name).toBe("Respected Elder");
    expect(summary?.opposition).toEqual({ label: "Royalists", percent: 50 });
  });

  it("opens a vacant elected presidency, then closes it when the monarchy returns", async () => {
    await reform("semiPresidential", 100);
    const formation = await db.collection("governmentFormations").findOne({ countryId: "UK" });
    expect(formation?.succession).toMatchObject({
      office: "president",
      fill: "direct_election",
      actingUntilTurn: 112,
    });
    const offices = db.collection("electedOfficials");
    expect(await offices.countDocuments({ countryId: "UK", officeType: "president" })).toBe(1);

    const restored = await reform("parliamentaryMonarchy", 200);
    expect(restored.monarchyTransition?.change).toBe("restored");
    expect(await offices.countDocuments({ countryId: "UK", officeType: "president" })).toBe(0);
    const after = await db.collection("governmentFormations").findOne({ countryId: "UK" });
    expect(after?.succession).toBeUndefined();
  });

  it("gives a bill that undoes the change public support, and no other bill", async () => {
    await reform("parliamentaryRepublic", 100);
    expect(await constitutionalReformContext(db, "UK", "parliamentaryMonarchy")).toEqual({
      fromGovernmentType: "parliamentaryRepublic",
      reversalSupport: 0.5,
    });
    expect(await constitutionalReformContext(db, "UK", "presidential")).toEqual({
      fromGovernmentType: "parliamentaryRepublic",
    });
  });
});
