import { randomUUID } from "node:crypto";
import { MongoClient, ObjectId, type Db } from "mongodb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withSessionDb } from "@/lib/db/sessionDb";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { enactSupplyBill, loadSupplyDocket, SupplyDocketUnavailable } from "./service";
import { renewUnopposedSupply } from "./automatic";
import type { SupplyPlan } from "./rules";
import { usAppropriationForProgram } from "@/lib/countries/us/appropriations";

const period = getFiscalCalendarConfig("US").startTurnInYear;
const national = { countryId: "US" } as const;
const region = { countryId: "US", stateId: "PA" } as const;
const base: SupplyPlan = {
  periodStart: period,
  kind: "annual",
  lines: [{ programId: "public_clinics", percent: 140 }],
};
const federalOmnibus: SupplyPlan = {
  periodStart: period,
  kind: "omnibus",
  durationYears: 4,
  escalation: { mode: "none" },
  lines: [{ programId: "public_clinics", percent: 140 }],
};
const port = process.env.AHD_SUPPLY_TEST_MONGO_PORT;
const law = {
  _id: new ObjectId(),
  scope: "national",
  countryId: "US",
  legislationTypeId: "public_clinics",
  title: "Community clinics",
  budgetCategory: "healthcare",
  annualCostUsd: 48000,
};
async function seed(db: Db) {
  await db.collection<{ _id: string; countryId: string }>("federalBudget").insertMany([
    { _id: "federal", countryId: "US" },
    { _id: "UK", countryId: "UK" },
  ]);
  await db.collection<{ _id: string; countryId: string }>("stateBudgets").insertMany([
    { _id: "PA", countryId: "US" },
    { _id: "ME", countryId: "US" },
  ]);
  await db
    .collection("enactedLaws")
    .insertMany([
      law,
      { ...law, _id: new ObjectId(), scope: "state", stateId: "PA" },
      { ...law, _id: new ObjectId(), legislationTypeId: "medicaid", title: "Medicaid" },
    ]);
  await db.collection("electedOfficials").insertMany([
    { countryId: "US", officeType: "president", characterId: new ObjectId() },
    { countryId: "US", officeType: "house", state: "ME", characterId: new ObjectId() },
    { countryId: "US", officeType: "governor", state: "PA", characterId: new ObjectId() },
    {
      countryId: "UK",
      officeType: "commons",
      isNPP: true,
      characterId: null,
      nppId: new ObjectId(),
    },
  ]);
}

async function exercise(db: Db) {
  await seed(db);
  const opening = await loadSupplyDocket(db, national, period - 1);
  expect(opening.status).toBe("opening");
  expect(opening.programs.find((p) => p.programId === "medicaid")?.protected).toBe(true);
  expect(await renewUnopposedSupply(db, period - 1)).toBe(2);
  expect(await renewUnopposedSupply(db, period - 1)).toBe(0);
  expect((await loadSupplyDocket(db, { countryId: "UK" }, period)).status).toBe("funded");
  expect((await loadSupplyDocket(db, { countryId: "US", stateId: "ME" }, period)).status).toBe(
    "funded"
  );
  const lapse = await loadSupplyDocket(db, national, period);
  expect(lapse.status).toBe("shutdown");
  expect(lapse.programs.find((p) => p.programId === "medicaid")?.percent).toBe(100);
  expect(lapse.programs.find((p) => p.programId === "public_clinics")).toMatchObject({
    percent: 0,
    currentPeriodPercent: 100,
  });
  expect(await enactSupplyBill(db, national, period + 1, "national-act", federalOmnibus)).toBe(
    "enacted"
  );
  expect(await enactSupplyBill(db, national, period + 1, "national-act", federalOmnibus)).toBe(
    "alreadyEnacted"
  );
  expect(
    (await loadSupplyDocket(db, national, period + 1)).programs.find(
      (p) => p.programId === "public_clinics"
    )?.percent
  ).toBe(140);
  expect((await loadSupplyDocket(db, region, period + 1)).status).toBe("shutdown");
  expect(
    await enactSupplyBill(db, region, period + 2, "state-cr", {
      ...base,
      kind: "continuation",
      lines: [],
    })
  ).toBe("enacted");
  expect((await loadSupplyDocket(db, region, period + 5)).status).toBe("continuation");
  expect((await loadSupplyDocket(db, region, period + 6)).status).toBe("shutdown");
  await db
    .collection("enactedLaws")
    .updateOne({ _id: law._id }, { $set: { repealedAt: new Date() } });
  expect(await enactSupplyBill(db, national, period + 6, "stale", federalOmnibus)).toBe(
    "ineligible"
  );
  await expect(
    loadSupplyDocket(db, { countryId: "UK", stateId: "PA" }, period + 6)
  ).rejects.toBeInstanceOf(SupplyDocketUnavailable);
}

describe("appropriations jurisdiction lifecycle", () => {
  it("resolves independent human and NPP governments, protects benefits, reopens late and rejects a repealed program", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      await exercise(createInMemoryDb() as unknown as Db);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("enacts a single four-year federal omnibus and rejects package IDs across all jurisdictions", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const db = createInMemoryDb() as unknown as Db;
      await seed(db);
      const packageId = usAppropriationForProgram("public_clinics");
      const scoped = { ...base, packageId };
      expect(
        await enactSupplyBill(db, region, period, "invalid-state", { ...scoped, lines: [] })
      ).toBe("ineligible");
      expect(
        await enactSupplyBill(db, { countryId: "UK" }, period, "invalid-foreign", {
          ...scoped,
          lines: [],
        })
      ).toBe("ineligible");
      expect(await enactSupplyBill(db, national, period, "invalid-package", scoped)).toBe(
        "ineligible"
      );
      expect(await enactSupplyBill(db, national, period, "first-omnibus", federalOmnibus)).toBe(
        "enacted"
      );
      const docket = await loadSupplyDocket(db, national, period);
      expect(docket.status).toBe("funded");
      expect(docket.fundedThrough).toBe(period + 4 * 48 - 1);
      expect(docket.omnibus?.enabled).toBe(true);
      expect((await loadSupplyDocket(db, region, period)).omnibus).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("does no database work when off", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    try {
      const db = {} as Db;
      expect(await renewUnopposedSupply(db, period)).toBe(0);
      expect(await enactSupplyBill(db, national, period, "test", base)).toBe("ineligible");
      await expect(loadSupplyDocket(db, national, period)).rejects.toBeInstanceOf(
        SupplyDocketUnavailable
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe.skipIf(!port)("appropriations local replica-set qualification", () => {
  let client: MongoClient;
  let db: Db;
  beforeAll(async () => {
    if (!/^\d{1,5}$/.test(port ?? "")) throw new Error("Provide a loopback test port.");
    client = new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, {
      monitorCommands: true,
      serverSelectionTimeoutMS: 5000,
    });
    await client.connect();
    db = client.db("supply_test_" + randomUUID().replaceAll("-", ""));
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
  });
  afterAll(async () => {
    try {
      if (db) await db.dropDatabase();
    } finally {
      await client?.close();
      vi.unstubAllEnvs();
    }
  });
  it("runs the same jurisdiction and recovery scenario on real collections", async () => {
    await exercise(db);
  });
  it("serializes concurrent federal omnibus enactments cleanly", async () => {
    await db.collection("enactedLaws").updateOne({ _id: law._id }, { $unset: { repealedAt: "" } });
    const nextPeriod = period + 48;
    const sign = (id: string, percent: number) =>
      withSessionDb(db, (txn) =>
        enactSupplyBill(txn, national, period + 7, id, {
          kind: "omnibus",
          durationYears: 4,
          escalation: { mode: "none" },
          periodStart: nextPeriod,
          lines: [{ programId: "public_clinics", percent }],
        })
      );
    expect(await Promise.all([sign("omni-one", 125), sign("omni-two", 150)])).toEqual([
      "enacted",
      "enacted",
    ]);
    expect(await sign("omni-one", 125)).toBe("alreadyEnacted");
    const docket = await loadSupplyDocket(db, national, nextPeriod);
    expect(docket.status).toBe("funded");
    expect(docket.fundedThrough).toBe(nextPeriod + 4 * 48 - 1);
  });
  it("rolls back a failed enactment and serializes concurrent changes to the same jurisdiction", async () => {
    const sign = (id: string, percent: number, txn: Db) =>
      enactSupplyBill(txn, region, period + 7, id, {
        ...base,
        lines: [{ programId: "public_clinics", percent }],
      });
    await expect(
      withSessionDb(db, async (txn) => {
        await sign("abort", 150, txn);
        throw new Error("abort test");
      })
    ).rejects.toThrow("abort test");
    expect((await loadSupplyDocket(db, region, period + 7)).status).toBe("shutdown");
    await Promise.all([
      withSessionDb(db, (txn) => sign("one", 150, txn)),
      withSessionDb(db, (txn) => sign("two", 75, txn)),
    ]);
    const state = (await db
      .collection<{ _id: string; legislativeSupply: { grants: { billId: string }[] } }>(
        "stateBudgets"
      )
      .findOne({ _id: "PA" }))!.legislativeSupply;
    expect(state.grants.map((g) => g.billId).sort()).toEqual(["one", "state-cr", "two"]);
    expect((await loadSupplyDocket(db, region, period + 7)).status).toBe("funded");
  });
});
