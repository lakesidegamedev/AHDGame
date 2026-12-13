import { MongoClient, ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthUserWithCharacter } from "@/lib/auth";
import type { Bill, Character } from "@/lib/db/types";
import { performNationalBillAction } from "@/lib/legislature/commands/nationalBillActions";
import { takeStateBillGovernorAction } from "@/lib/legislature/commands/stateBillActions";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { fiscalPeriod } from "./rules";
import { loadSupplyDocket } from "./service";
import { spendingProvider } from "@/lib/metricEngine/spendingProvider";
import { getRegionalExecutiveOfficeKey } from "@/lib/constants/countries";

vi.mock("@/lib/news", () => ({ generateBillSignedNews: vi.fn(), generateBillVetoedNews: vi.fn() }));
vi.mock("@/lib/discordWebhooks", async (original) => ({
  ...(await original<typeof import("@/lib/discordWebhooks")>()),
  sendCountryGameEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));

const port = process.env.AHD_SUPPLY_TEST_MONGO_PORT;
const isolated = /^\d{1,5}$/.test(port ?? "");
const uri = isolated
  ? `mongodb://127.0.0.1:${port}/?directConnection=true`
  : process.env.MONGODB_URI;
const database = isolated
  ? "supply_assent_test_" + new ObjectId().toHexString()
  : process.env.MONGODB_DB;
const address = (isolated || database === "ahd_supply_bills") && uri && new URL(uri);
const enabled =
  address &&
  ["localhost", "127.0.0.1"].includes(address.hostname) &&
  (isolated || database === "ahd_supply_bills");
const turn = 100;
const periodStart = fiscalPeriod(turn, getFiscalCalendarConfig("US").startTurnInYear).periodStart;

describe.skipIf(!enabled)("legislative supply at the national and regional executive desks", () => {
  let client: MongoClient;
  const governor = new ObjectId();
  const president = new ObjectId();
  const stateId = "B" + new ObjectId().toHexString().toUpperCase();
  const program = isolated
    ? "us.health.outcomes.primary"
    : "clinic-" + new ObjectId().toHexString();
  const benefit = "social_security-" + new ObjectId().toHexString();
  const byCategory = { healthcare: 100, socialSecurity: 100 };
  const lines = [
    { programId: program, category: "healthcare", annual: 100, protected: false },
    { programId: benefit, category: "socialSecurity", annual: 100, protected: true },
  ];

  beforeAll(async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    if (isolated) {
      vi.stubEnv("MONGODB_URI", uri!);
      vi.stubEnv("MONGODB_DB", database!);
    }
    client = await MongoClient.connect(uri!);
    const db = client.db(database);
    await db
      .collection<{ _id: string }>("gameState")
      .updateOne(
        { _id: "current" },
        { $set: { currentTurn: turn, currentYear: 2027 } },
        { upsert: true }
      );
    await db
      .collection<{ _id: string }>("federalBudget")
      .updateOne(
        { _id: "federal" },
        { $set: { countryId: "US", spending: { byCategory, supplyPrograms: lines } } },
        { upsert: true }
      );
    await db
      .collection<{
        _id: string;
        countryId: string;
        spending: { byCategory: Record<string, number> };
        regionalProgramSettlements: Record<string, unknown>;
      }>("stateBudgets")
      .insertOne({
        _id: stateId,
        countryId: "US",
        spending: { byCategory },
        regionalProgramSettlements: Object.fromEntries(
          lines.map((line) => [
            line.programId,
            {
              legislationTypeId: line.programId,
              policyOptionId: "open",
              budgetCategory: line.category,
              authorizedCost: line.annual,
            },
          ])
        ),
      });
    await db.collection("electedOfficials").insertMany([
      {
        characterId: governor,
        countryId: "US",
        state: stateId,
        officeType: getRegionalExecutiveOfficeKey("US"),
      },
      { characterId: president, countryId: "US", officeType: "president" },
    ]);
    await db.collection("enactedLaws").insertMany(
      [{ scope: "national" }, { scope: "state", stateId }].flatMap((jurisdiction) =>
        lines.map((line) => ({
          ...jurisdiction,
          countryId: "US",
          legislationTypeId: line.programId,
          title: line.protected ? "Statutory benefits" : "Community clinics",
          annualCostUsd: line.annual,
          budgetCategory: line.category,
        }))
      )
    );
  });
  afterAll(async () => {
    try {
      if (isolated) await client?.db(database).dropDatabase();
    } finally {
      await client?.close();
      vi.unstubAllEnvs();
    }
  });

  it.each(["national", "regional"] as const)(
    "only passed and signed %s bills fund a program",
    async (level) => {
      const db = client.db(database);
      const regional = level === "regional";
      const bills = db.collection(regional ? "stateBills" : "bills");
      const owner = db.collection<{
        _id: string;
        legislativeSupply?: {
          revision: number;
          grants: { billId: string; lines: { programId: string; percent: number }[] }[];
        };
      }>(regional ? "stateBudgets" : "federalBudget");
      const ownerId = regional ? stateId : "federal";
      const before = (await owner.findOne({ _id: ownerId }))?.legislativeSupply?.revision ?? 0;
      const character = {
        _id: regional ? governor : president,
        name: "Test official",
      } as Character;
      const user = {
        userId: new ObjectId().toHexString(),
        isAdmin: false,
        character,
      } as AuthUserWithCharacter;
      const act = async (id: ObjectId, approve: boolean) =>
        regional
          ? takeStateBillGovernorAction(
              db,
              "US",
              stateId,
              id.toHexString(),
              user,
              approve ? "signed" : "vetoed"
            )
          : performNationalBillAction(db, {
              authUser: user,
              character,
              bill: { _id: id } as Bill,
              countryId: "US",
              input: { action: "presidential_action", decision: approve ? "sign" : "veto" },
            });
      const bill = {
        countryId: "US",
        stateId: regional ? stateId : "federal",
        originChamber: "house",
        currentChamber: "house",
        title: "Clinic supply",
        summary: "Continue clinic funding.",
        sponsorId: null,
        sponsorName: "Assembly",
        category: "appropriations",
        supplyPlan: regional
          ? {
              periodStart,
              kind: "annual",
              lines: [{ programId: program, percent: 60 }],
            }
          : {
              periodStart,
              kind: "omnibus",
              durationYears: 4,
              escalation: { mode: "none" },
              lines: [{ programId: program, percent: 60 }],
            },
        votes: {},
        votesFor: 1,
        votesAgainst: 0,
        votesAbstain: 0,
        provisions: [],
      };
      const rejected = await bills.insertOne({ ...bill, status: "failed" });
      expect((await act(rejected.insertedId, true)).status).toBe(regional ? 400 : 409);
      const awaiting = regional ? "passed" : "enrolled";
      const vetoed = await bills.insertOne({ ...bill, status: awaiting });
      expect((await act(vetoed.insertedId, false)).status).toBe(200);
      expect((await bills.findOne({ _id: vetoed.insertedId }))?.status).toBe("veto_override");
      expect((await owner.findOne({ _id: ownerId }))?.legislativeSupply?.revision ?? 0).toBe(
        before
      );
      const protectedChange = await bills.insertOne({
        ...bill,
        status: awaiting,
        supplyPlan: {
          ...bill.supplyPlan,
          lines: [{ programId: benefit, percent: 60 }],
        },
      });
      expect((await act(protectedChange.insertedId, true)).status).toBe(200);
      expect((await bills.findOne({ _id: protectedChange.insertedId }))?.supplyOutcome).toBe(
        "ineligible"
      );
      expect((await owner.findOne({ _id: ownerId }))?.legislativeSupply?.revision ?? 0).toBe(
        before
      );
      const signed = await bills.insertOne({ ...bill, status: awaiting });
      expect((await act(signed.insertedId, true)).status).toBe(200);
      expect((await act(signed.insertedId, true)).status).toBe(regional ? 400 : 409);
      expect(await bills.findOne({ _id: signed.insertedId })).toMatchObject({
        supplyOutcome: "enacted",
        status: regional ? "enacted" : "signed",
      });
      const supply = (await owner.findOne({ _id: ownerId }))!.legislativeSupply!;
      expect(supply.revision).toBe(before + 1);
      expect(
        supply.grants.find((g) => g.billId === signed.insertedId.toHexString())?.lines
      ).toContainEqual({ programId: program, percent: 60 });
      const scope = { countryId: "US" as const, ...(regional ? { stateId } : {}) };
      const docket = await loadSupplyDocket(db, scope, turn);
      expect(docket.status).toBe("funded");
      if (!regional) {
        expect(docket.omnibus?.enabled).toBe(true);
      }
      expect(docket.programs.find((p) => p.programId === benefit)).toMatchObject({
        protected: true,
        percent: 100,
      });
      expect(docket.programs.find((p) => p.programId === program)).toMatchObject({
        protected: false,
        percent: 60,
      });
      const spending = await spendingProvider(db, {
        turn,
        states: [{ _id: stateId, countryId: "US", population: 10 }],
        ...(regional ? { federalBudgets: [] } : { stateBudgets: [] }),
      });
      expect(spending.perCapitaByRegion.get(stateId)).toMatchObject({ healthcare: 6, social: 10 });
    }
  );
});
