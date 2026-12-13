import { ObjectId, type Db } from "mongodb";
import { afterEach, expect, it, vi } from "vitest";
import type { AuthUserWithCharacter } from "@/lib/auth";
import type { SupplyPlan } from "@/lib/appropriations/rules";
import type { Bill, StateBill } from "@/lib/db/types";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { proposeNationalBill } from "./proposeNationalBill";
import { proposeStateBill } from "./proposeStateBill";

vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (db: Db, work: (db: Db) => unknown) => work(db),
  boundSession: () => undefined,
  afterCommit: vi.fn(),
}));
vi.mock("@/lib/countryAccess", () => ({ getEnabledCountryIds: async () => ["US", "UK", "CN"] }));

afterEach(() => vi.unstubAllEnvs());

it.each([
  {
    countryId: "US",
    stateId: "",
    officeType: "president",
    chamber: "house",
    durationYears: 4,
    isPm: false,
    expected: 140,
  },
  {
    countryId: "US",
    stateId: "TX",
    officeType: "stateSenate",
    chamber: "stateSenate",
    durationYears: 1,
    isPm: false,
    expected: 300,
  },
  {
    countryId: "UK",
    stateId: "",
    officeType: "commons",
    chamber: "commons",
    durationYears: 5,
    isPm: true,
    expected: 422,
  },
  {
    countryId: "CN",
    stateId: "XB",
    officeType: "peoplesCongress",
    chamber: "peoplesCongress",
    durationYears: 1,
    isPm: false,
    expected: 515,
  },
] as const)(
  "files only the authorized spending schedule in $countryId/$stateId",
  async ({ countryId, stateId, officeType, chamber, durationYears, isPm, expected }) => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("gameState", [
      { _id: "current", currentTurn: 39, currentYear: 2027, preset: "2027-default" },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "federal",
        countryId: "US",
        currencyCode: "USD",
        spending: {
          total: 140,
          debtInterest: 20,
          byCategory: { other: 120 },
          supplyPrograms: [
            {
              programId: "us.sec.agriculturalParity",
              annual: 120,
              category: "other",
              protected: false,
            },
          ],
        },
      },
      {
        _id: "UK",
        countryId: "UK",
        currencyCode: "GBP",
        spending: { total: 422, debtInterest: 22, byCategory: { other: 400 } },
      },
    ]);
    memory.seed("stateBudgets", [
      {
        _id: "TX",
        countryId: "US",
        authorizedSpending: { total: 300, byCategory: { other: 300 } },
      },
    ]);
    memory.seed("regionalBudgets", [{ _id: "XB", countryId: "CN", enactedBillCosts: 515 }]);
    const character = {
      _id: new ObjectId(),
      userId: new ObjectId(),
      name: "Delegate",
      actions: 50,
    };
    memory.seed("characters", [character]);
    memory.seed("electedOfficials", [
      { _id: new ObjectId(), countryId, state: stateId, officeType, characterId: character._id },
    ]);
    if (isPm) {
      memory.seed("governmentFormations", [
        { _id: countryId, status: "formed", pmCharacterId: character._id },
      ]);
    }
    const user = {
      userId: character.userId.toHexString(),
      isAdmin: false,
      character,
    } as unknown as AuthUserWithCharacter;
    const isNationalOmnibus = !stateId;
    const annualPlan: SupplyPlan = { periodStart: 40, kind: "annual", lines: [] };
    const omnibusPlan: SupplyPlan = {
      periodStart: 40,
      kind: "omnibus",
      durationYears,
      escalation: { mode: "none" },
      lines: [],
    };
    const file = (supplyPlan: SupplyPlan) => {
      const input = {
        title: isNationalOmnibus ? "Omnibus supply" : "Annual supply",
        summary: "Fund the next fiscal period.",
        category: "appropriations",
        provisions: [],
        supplyPlan,
      };
      return stateId
        ? proposeStateBill(db, countryId, stateId, user, input)
        : proposeNationalBill(db, countryId, user, { ...input, chamber });
    };
    const bills = db.collection<Bill | StateBill>(stateId ? "stateBills" : "bills");
    const rejected = await file(isNationalOmnibus ? annualPlan : omnibusPlan);
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(400);
    expect(await bills.countDocuments({})).toBe(0);
    expect((await db.collection("characters").findOne({ _id: character._id }))?.actions).toBe(50);

    const valid = isNationalOmnibus ? omnibusPlan : annualPlan;
    const filed = await file(valid);
    expect(filed.status, JSON.stringify(filed.body)).toBe(stateId ? 200 : 201);
    const bill = await bills.findOne({ countryId });
    expect(bill).toMatchObject({
      ...(stateId ? { stateId } : { originChamber: chamber }),
      status: "active",
      supplyPlan: valid,
      supplyStatement: { proposedTotal: expected },
    });
    expect(
      bill?.supplyStatement?.lines.reduce((sum, line) => sum + (line.proposedAnnual ?? 0), 0)
    ).toBe(expected);
  }
);
