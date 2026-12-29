import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import {
  annualDeathProbability,
  annualRetirementProbability,
  backfillBirthYear,
  nppAgeAtYear,
  nppRetiresThisTurn,
  processNppMortality,
  randomReplacementBirthYear,
} from "@/lib/npp/mortality";
import type { NPP } from "@/lib/db/types/npp";
import { createSystemNewsPost } from "@/lib/news";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { NPP_TURNOVER_CONFIG as CONFIG } from "@/lib/npp/turnoverData";
import { DEFAULT_GAME_STATE_FLAGS } from "@/lib/seeds/reference/featureFlagDefaults";

vi.mock("@/lib/news", () => ({ createSystemNewsPost: vi.fn().mockResolvedValue(undefined) }));

vi.mock("@/lib/nppAutonomy/featureFlag", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/nppAutonomy/featureFlag")>();
  return { ...mod, nppAutonomyAtLeast: vi.fn() };
});

function npp(over: Partial<NPP> = {}): NPP {
  return {
    _id: new ObjectId(),
    name: "Test NPP",
    countryId: "US",
    homeState: "CA",
    party: "1",
    currentOffice: { type: "house", state: "CA", seatsHeld: 1 },
    birthYear: 1950,
    gender: "male",
    ethnicity: "white",
    politicalInfluence: 10,
    favorability: 50,
    policies: { economic: 0, social: 0 },
    personality: { loyalty: 50, ambition: 50, stubbornness: 40 },
    generatedAt: new Date(),
    retiredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as NPP;
}

describe("nppAgeAtYear", () => {
  it("computes whole game years from birth year", () => {
    expect(nppAgeAtYear({ birthYear: 1930 }, 1991)).toBe(61);
    expect(nppAgeAtYear({ birthYear: 1947 }, 2019)).toBe(72);
  });

  it("returns null when no birth year is on record", () => {
    expect(nppAgeAtYear({}, 2019)).toBeNull();
    expect(nppAgeAtYear({ birthYear: null }, 2019)).toBeNull();
  });
});

describe("annualDeathProbability", () => {
  it("rises monotonically with age at actuarial orders of magnitude", () => {
    const p30 = annualDeathProbability(30, CONFIG.death);
    const p50 = annualDeathProbability(50, CONFIG.death);
    const p65 = annualDeathProbability(65, CONFIG.death);
    const p85 = annualDeathProbability(85, CONFIG.death);
    expect(p30).toBeGreaterThan(0);
    expect(p30).toBeLessThan(p50);
    expect(p50).toBeLessThan(p65);
    expect(p65).toBeLessThan(p85);
    expect(p30).toBeLessThan(0.005);
    expect(p65).toBeGreaterThan(0.005);
  });

  it("caps at 50% and rejects nonsense", () => {
    expect(annualDeathProbability(150, CONFIG.death)).toBe(0.5);
    expect(annualDeathProbability(-5, CONFIG.death)).toBe(0);
  });
});

describe("randomReplacementBirthYear", () => {
  it("mints a working-age adult (32-68)", () => {
    for (let i = 0; i < 200; i++) {
      const y = randomReplacementBirthYear(2019, Math.random, CONFIG.replacement);
      expect(2019 - y).toBeGreaterThanOrEqual(32);
      expect(2019 - y).toBeLessThanOrEqual(68);
    }
  });
});

describe("annualRetirementProbability", () => {
  it("is zero before 70, climbs to 35% at 80 and holds", () => {
    expect(annualRetirementProbability(69, CONFIG.retirement)).toBe(0);
    expect(annualRetirementProbability(70, CONFIG.retirement)).toBeCloseTo(0.05);
    expect(annualRetirementProbability(75, CONFIG.retirement)).toBeCloseTo(0.2);
    expect(annualRetirementProbability(80, CONFIG.retirement)).toBeCloseTo(0.35);
    expect(annualRetirementProbability(95, CONFIG.retirement)).toBeCloseTo(0.35);
    expect(annualRetirementProbability(Number.NaN, CONFIG.retirement)).toBe(0);
  });

  it("rolls per turn at the annual rate divided by turns per year", () => {
    expect(nppRetiresThisTurn(80, () => 0.35 / 48 - 1e-9, 48, CONFIG.retirement)).toBe(true);
    expect(nppRetiresThisTurn(80, () => 0.35 / 48 + 1e-9, 48, CONFIG.retirement)).toBe(false);
    expect(nppRetiresThisTurn(60, () => 0, 48, CONFIG.retirement)).toBe(false);
    expect(nppRetiresThisTurn(80, () => 0, 0, CONFIG.retirement)).toBe(false);
  });
});

describe("backfillBirthYear", () => {
  it("is deterministic per id and lands on ages 35-70", () => {
    const ages = new Set<number>();
    for (let i = 0; i < 500; i++) {
      const id = new ObjectId().toHexString();
      const y = backfillBirthYear(id, 2027, CONFIG.backfill);
      expect(backfillBirthYear(id, 2027, CONFIG.backfill)).toBe(y);
      expect(2027 - y).toBeGreaterThanOrEqual(35);
      expect(2027 - y).toBeLessThanOrEqual(70);
      ages.add(2027 - y);
    }
    expect(ages.size).toBeGreaterThan(20);
  });
});

describe("processNppMortality", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
  });

  function seedNpps(docs: NPP[]) {
    db.collection("npps");
    db.collectionMocks["npps"].find.mockReturnValue({
      project: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue(docs),
      }),
    });
  }

  function mintStub(dead: NPP) {
    return Promise.resolve(
      npp({
        _id: new ObjectId(),
        name: "Replacement Person",
        birthYear: 1975,
        currentOffice: dead.currentOffice,
      })
    );
  }

  it("retires the dead NPP, inserts an aged successor, and repoints the office", async () => {
    vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
    const dead = npp({ birthYear: 1900 });
    db.collection("electedOfficials");
    seedNpps([dead]);

    const result = await processNppMortality(db as unknown as Db, {
      now: new Date("2019-01-01T00:00:00Z"),
      year: 2019,
      rng: () => 0, // certain death
      mintReplacement: mintStub,
    });

    expect(result).toMatchObject({ deaths: 1, retirements: 0, replacements: 1 });
    const npps = db.collectionMocks["npps"];
    const insertedDocs = npps.insertMany.mock.calls.flatMap(
      (call: unknown[]) => call[0] as Array<Record<string, unknown>>
    );
    expect(insertedDocs).toHaveLength(1);
    const nppOps = npps.bulkWrite.mock.calls.flatMap(
      (call: unknown[]) =>
        call[0] as Array<{
          updateOne?: {
            filter: Record<string, unknown>;
            update: { $set: Record<string, unknown> };
          };
        }>
    );
    const retiredOp = nppOps.find(
      (op) => op.updateOne && String(op.updateOne.filter._id) === String(dead._id)
    )?.updateOne;
    expect(retiredOp?.update).toEqual(
      expect.objectContaining({ $set: expect.objectContaining({ currentOffice: null }) })
    );
    const retiredSet = retiredOp!.update.$set;
    expect(retiredSet.retiredAt).toBeInstanceOf(Date);
    const officials = db.collectionMocks["electedOfficials"];
    const officialOps = officials.bulkWrite.mock.calls.flatMap(
      (call: unknown[]) =>
        call[0] as Array<{
          updateMany?: {
            filter: Record<string, unknown>;
            update: { $set: Record<string, unknown> };
          };
        }>
    );
    expect(officialOps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          updateMany: expect.objectContaining({
            filter: { nppId: dead._id },
            update: expect.objectContaining({
              $set: expect.objectContaining({ characterName: "Replacement Person" }),
            }),
          }),
        }),
      ])
    );
    const inserted = insertedDocs[0];
    expect(inserted.birthYear).toBe(1975);
  });

  it("vacates the CEO seat of companies the dead NPP ran", async () => {
    vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
    const dead = npp({ birthYear: 1900 });
    db.collection("corporations");
    seedNpps([dead]);

    await processNppMortality(db as unknown as Db, {
      now: new Date("2019-01-01T00:00:00Z"),
      year: 2019,
      rng: () => 0,
      mintReplacement: mintStub,
    });

    expect(db.collectionMocks["corporations"].updateMany).toHaveBeenCalledWith(
      { ceoId: { $in: [dead._id] }, caretakerCeo: { $exists: false }, ceoVacant: { $ne: true } },
      expect.objectContaining({ $set: expect.objectContaining({ ceoVacant: true }) })
    );
  });

  it("repoints head-of-government formation ids to the successor", async () => {
    vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
    const dead = npp({ birthYear: 1900 });
    db.collection("governmentFormations");
    seedNpps([dead]);

    await processNppMortality(db as unknown as Db, {
      now: new Date("2019-01-01T00:00:00Z"),
      year: 2019,
      rng: () => 0,
      mintReplacement: mintStub,
    });

    const formations = db.collectionMocks["governmentFormations"];
    const formationOps = formations.bulkWrite.mock.calls.flatMap(
      (call: unknown[]) =>
        call[0] as Array<{
          updateMany?: {
            filter: Record<string, unknown>;
            update: { $set: Record<string, unknown> };
          };
        }>
    );
    expect(formationOps).toHaveLength(3);
    for (const [field, nameField] of [
      ["pmNppId", "pmName"],
      ["presidentNppId", "presidentName"],
      ["hosNppId", "hosName"],
    ]) {
      expect(formationOps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            updateMany: expect.objectContaining({
              filter: { [field]: dead._id },
              update: expect.objectContaining({
                $set: expect.objectContaining({
                  [field]: expect.any(ObjectId),
                  [nameField]: "Replacement Person",
                }),
              }),
            }),
          }),
        ])
      );
    }
  });

  it("hands cabinet posts, national leadership and player-company caretaking to the successor", async () => {
    vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
    const dead = npp({ birthYear: 1900 });
    const caretakenCorpId = new ObjectId();
    db.collection("cabinetMembers");
    db.collection("countryLeaderStates");
    db.collection("corporations");
    db.collectionMocks["corporations"].find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: caretakenCorpId, ceoId: dead._id }]),
    });
    seedNpps([dead]);

    await processNppMortality(db as unknown as Db, {
      now: new Date("2019-01-01T00:00:00Z"),
      year: 2019,
      rng: () => 0,
      mintReplacement: mintStub,
    });

    expect(db.collectionMocks["cabinetMembers"].bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateMany: {
            filter: { nppId: dead._id },
            update: {
              $set: expect.objectContaining({
                nppId: expect.any(ObjectId),
                characterName: "Replacement Person",
              }),
            },
          },
        },
      ],
      { ordered: false }
    );
    expect(db.collectionMocks["countryLeaderStates"].bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateMany: {
            filter: { leaderNppId: dead._id },
            update: { $set: { leaderNppId: expect.any(ObjectId) } },
          },
        },
      ],
      { ordered: false }
    );
    expect(db.collectionMocks["corporations"].bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: { _id: caretakenCorpId },
            update: { $set: expect.objectContaining({ ceoId: expect.any(ObjectId) }) },
          },
        },
      ],
      { ordered: false }
    );
  });

  it("withdraws active election candidacies for the dead NPP", async () => {
    vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
    const dead = npp({ birthYear: 1900 });
    seedNpps([dead]);

    await processNppMortality(db as unknown as Db, {
      now: new Date("2019-01-01T00:00:00Z"),
      year: 2019,
      rng: () => 0,
      mintReplacement: mintStub,
    });

    expect(db.collectionMocks["electionCandidates"]!.updateMany).toHaveBeenCalledWith(
      { nppId: { $in: [dead._id] }, status: "active" },
      { $set: { status: "withdrawn", withdrawnAt: expect.any(Date) } }
    );
  });

  it.each(["BG", "HU"] as const)(
    "preserves%s native slate owners without rolling or minting",
    async (countryId) => {
      vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
      const owner = npp({ countryId, birthYear: 1900 });
      seedNpps([owner]);
      db.collection("electedOfficials");
      db.collectionMocks["electedOfficials"].distinct.mockResolvedValue([owner._id]);
      const rng = vi.fn(() => 0),
        mint = vi.fn(mintStub);
      expect(
        await processNppMortality(db as unknown as Db, {
          now: new Date("1991-01-01"),
          year: 1991,
          rng,
          mintReplacement: mint,
        })
      ).toMatchObject({ deaths: 0, retirements: 0, replacements: 0 });
      expect(rng).not.toHaveBeenCalled();
      expect(mint).not.toHaveBeenCalled();
      expect(db.collectionMocks["npps"].insertOne).not.toHaveBeenCalled();
      expect(db.collectionMocks["npps"].updateOne).not.toHaveBeenCalled();
      expect(db.collectionMocks["electedOfficials"].updateMany).not.toHaveBeenCalled();
      expect(db.collectionMocks["electedOfficials"].distinct).toHaveBeenCalledTimes(1);
      expect(db.collectionMocks["electedOfficials"].distinct).toHaveBeenCalledWith(
        "nppId",
        expect.objectContaining({ seatsHeld: 1 })
      );
    }
  );
  it("retains ordinary Bulgarian mortality for unmarked offices", async () => {
    vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
    seedNpps([npp({ countryId: "BG", birthYear: 1900 })]);
    expect(
      await processNppMortality(db as unknown as Db, {
        now: new Date("1991-01-01"),
        year: 1991,
        rng: () => 0,
        mintReplacement: mintStub,
      })
    ).toMatchObject({ deaths: 1, retirements: 0, replacements: 1 });
  });
  it("leaves the young alive", async () => {
    vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
    seedNpps([npp({ birthYear: 1980 })]);

    const result = await processNppMortality(db as unknown as Db, {
      now: new Date("2019-01-01T00:00:00Z"),
      year: 2019,
      rng: () => 0.9999999, // certain survival
      mintReplacement: mintStub,
    });

    expect(result).toMatchObject({ deaths: 0, retirements: 0, replacements: 0 });
    expect(db.collectionMocks["npps"].insertOne).not.toHaveBeenCalled();
  });

  it("skips non-V5 countries, birth-year-less NPPs, and technocrats without rolling", async () => {
    const gate = vi.mocked(nppAutonomyAtLeast);
    gate.mockImplementation(async (_db, countryId) => countryId === "US");
    const rng = vi.fn(() => 0); // would kill anything rolled
    seedNpps([
      npp({ birthYear: 1900, countryId: "UK" }),
      npp({ birthYear: null }),
      npp({ birthYear: 1900, isTechnocrat: true }),
      npp({ birthYear: 1900, currentOffice: null }),
    ]);

    // Technocrats and unseated NPPs are filtered in the query; the other two
    // reach the eligibility guard without rolling.
    const result = await processNppMortality(db as unknown as Db, {
      now: new Date("2019-01-01T00:00:00Z"),
      year: 2019,
      rng,
      mintReplacement: mintStub,
    });

    expect(result).toMatchObject({ deaths: 0, retirements: 0, replacements: 0 });
    expect(rng).not.toHaveBeenCalled();
  });

  describe("nppTurnoverEnabled", () => {
    function setTurnover(value: boolean | undefined) {
      db.collection("gameState");
      db.collectionMocks["gameState"].findOne.mockResolvedValue(
        value === undefined ? {} : { nppTurnoverEnabled: value }
      );
    }

    function seedWithBackfill(missing: Array<{ _id: ObjectId }>, docs: NPP[]) {
      db.collection("npps");
      db.collectionMocks["npps"].find
        .mockReturnValueOnce({
          limit: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue(missing) }),
        })
        .mockReturnValue({
          project: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue(docs) }),
        });
    }

    it("is on for fresh worlds", () => {
      expect(DEFAULT_GAME_STATE_FLAGS.nppTurnoverEnabled).toBe(true);
    });

    it("turns NPPs over below V5 when the flag is on", async () => {
      setTurnover(true);
      vi.mocked(nppAutonomyAtLeast).mockResolvedValue(false);
      seedWithBackfill([], [npp({ countryId: "UK", birthYear: 1900 })]);

      const result = await processNppMortality(db as unknown as Db, {
        now: new Date("2027-01-01T00:00:00Z"),
        year: 2027,
        rng: () => 0,
        mintReplacement: mintStub,
      });

      expect(result).toMatchObject({ deaths: 1, replacements: 1 });
      expect(nppAutonomyAtLeast).not.toHaveBeenCalled();
    });

    it("never turns over US NPPs", async () => {
      setTurnover(true);
      const rng = vi.fn(() => 0);
      seedWithBackfill([], [npp({ countryId: "US", birthYear: 1900 })]);

      const result = await processNppMortality(db as unknown as Db, {
        now: new Date("2027-01-01T00:00:00Z"),
        year: 2027,
        rng,
        mintReplacement: mintStub,
      });

      expect(result).toMatchObject({ deaths: 0, retirements: 0, replacements: 0 });
      expect(rng).not.toHaveBeenCalled();
    });

    it("retires an old survivor and seats a successor like a death", async () => {
      setTurnover(true);
      const old = npp({ countryId: "UK", birthYear: 1947 }); // 80 in 2027
      seedWithBackfill([], [old]);
      const rolls = [0.99, 0]; // survive the death roll, then retire
      const mint = vi.fn(mintStub);

      const result = await processNppMortality(db as unknown as Db, {
        now: new Date("2027-01-01T00:00:00Z"),
        year: 2027,
        rng: () => rolls.shift() ?? 0.99,
        mintReplacement: mint,
      });

      expect(result).toMatchObject({ deaths: 0, retirements: 1, replacements: 1 });
      expect(mint).toHaveBeenCalledTimes(1);
      const nppOps = db.collectionMocks["npps"].bulkWrite.mock.calls.flatMap(
        (call: unknown[]) =>
          call[0] as Array<{
            updateOne?: { filter: Record<string, unknown>; update: Record<string, unknown> };
          }>
      );
      expect(nppOps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            updateOne: expect.objectContaining({
              filter: { _id: old._id },
              update: {
                $set: expect.objectContaining({ retiredAt: expect.any(Date), currentOffice: null }),
              },
            }),
          }),
        ])
      );
      const officialOps = db.collectionMocks["electedOfficials"]!.bulkWrite.mock.calls.flatMap(
        (call: unknown[]) =>
          call[0] as Array<{
            updateMany?: { filter: Record<string, unknown>; update: Record<string, unknown> };
          }>
      );
      expect(officialOps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            updateMany: expect.objectContaining({
              filter: { nppId: old._id },
            }),
          }),
        ])
      );
    });

    it("backfills missing birth years for seated NPPs", async () => {
      setTurnover(true);
      const missing = [{ _id: new ObjectId() }, { _id: new ObjectId() }];
      seedWithBackfill(missing, []);

      const result = await processNppMortality(db as unknown as Db, {
        now: new Date("2027-01-01T00:00:00Z"),
        year: 2027,
        rng: () => 0.99,
        mintReplacement: mintStub,
      });

      expect(result.birthYearsAssigned).toBe(2);
      const [ops] = db.collectionMocks["npps"].bulkWrite.mock.calls[0];
      expect(ops).toHaveLength(2);
      expect(ops[0].updateOne.filter).toEqual({ _id: missing[0]._id, birthYear: null });
      expect(ops[0].updateOne.update.$set.birthYear).toBe(
        backfillBirthYear(missing[0]._id.toHexString(), 2027, CONFIG.backfill)
      );
    });

    describe("leaders", () => {
      const now = new Date("2027-01-01T00:00:00Z");
      const turnsAway = (turns: number) => new Date(now.getTime() + turns * 3_600_000);

      function seatLeader(leader: NPP, termTurns: number | null) {
        const cursorOf = (rows: unknown[]) => ({ toArray: vi.fn().mockResolvedValue(rows) });
        db.collection("governmentFormations");
        db.collectionMocks["governmentFormations"].find.mockReturnValue(
          cursorOf([{ pmNppId: leader._id }])
        );
        db.collection("electedOfficials");
        db.collectionMocks["electedOfficials"].find.mockReturnValue(
          cursorOf(
            termTurns === null ? [] : [{ nppId: leader._id, termEnds: turnsAway(termTurns) }]
          )
        );
      }

      async function run() {
        return processNppMortality(db as unknown as Db, {
          now,
          year: 2027,
          // survive death, then always pass the retirement roll
          rng: (() => {
            let n = 0;
            return () => (n++ % 2 === 0 ? 0.99 : 0);
          })(),
          mintReplacement: mintStub,
        });
      }

      it("holds a mid-term leader in office until the window before the term ends", async () => {
        setTurnover(true);
        const leader = npp({ countryId: "UK", birthYear: 1947 });
        seatLeader(leader, CONFIG.leaders.windowTurns + 50);
        seedWithBackfill([], [leader]);

        const result = await run();

        expect(result).toMatchObject({ retirements: 0, leadersDeparted: 0 });
        expect(createSystemNewsPost).not.toHaveBeenCalled();
      });

      it("retires a leader inside the window and posts news", async () => {
        setTurnover(true);
        const leader = npp({ countryId: "UK", birthYear: 1947, name: "Ada Quill" });
        seatLeader(leader, 5);
        seedWithBackfill([], [leader]);

        const result = await run();

        expect(result).toMatchObject({ retirements: 1, leadersDeparted: 1 });
        expect(createSystemNewsPost).toHaveBeenCalledTimes(1);
        expect(vi.mocked(createSystemNewsPost).mock.calls[0]?.[0]).toContain("Ada Quill");
      });

      it("retires a very old leader mid-term", async () => {
        setTurnover(true);
        const leader = npp({ countryId: "UK", birthYear: 1930 });
        seatLeader(leader, 150);
        seedWithBackfill([], [leader]);

        expect(await run()).toMatchObject({ retirements: 1, leadersDeparted: 1 });
      });
    });

    it("keeps the V5 gate, no retirement and no backfill when the flag is absent", async () => {
      setTurnover(undefined);
      vi.mocked(nppAutonomyAtLeast).mockImplementation(
        async (_db, countryId) => countryId === "US"
      );
      const rng = vi.fn().mockReturnValueOnce(0.99).mockReturnValue(0);
      seedNpps([npp({ birthYear: 1947 }), npp({ countryId: "UK", birthYear: 1900 })]);

      const result = await processNppMortality(db as unknown as Db, {
        now: new Date("2027-01-01T00:00:00Z"),
        year: 2027,
        rng,
        mintReplacement: mintStub,
      });

      // The US 80-year-old survives the only roll it gets; the UK NPP is gated.
      expect(result).toEqual({
        deaths: 0,
        retirements: 0,
        replacements: 0,
        birthYearsAssigned: 0,
        leadersDeparted: 0,
      });
      expect(rng).toHaveBeenCalledTimes(1);
      expect(db.collectionMocks["npps"].bulkWrite).not.toHaveBeenCalled();
    });

    it("does nothing when the flag is off", async () => {
      setTurnover(false);
      vi.mocked(nppAutonomyAtLeast).mockResolvedValue(true);
      seedNpps([npp({ countryId: "UK", birthYear: 1900 })]);

      const result = await processNppMortality(db as unknown as Db, {
        now: new Date("2027-01-01T00:00:00Z"),
        year: 2027,
        rng: () => 0,
        mintReplacement: mintStub,
      });

      expect(result).toEqual({
        deaths: 0,
        retirements: 0,
        replacements: 0,
        birthYearsAssigned: 0,
        leadersDeparted: 0,
      });
      expect(db.collectionMocks["npps"].find).not.toHaveBeenCalled();
    });
  });
});
