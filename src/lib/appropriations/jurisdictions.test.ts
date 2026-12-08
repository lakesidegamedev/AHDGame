import { ObjectId, type Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { ALL_COUNTRY_IDS, getCountryConfig } from "@/lib/constants/countries";
import { resolveCountryOfficeLayout } from "@/lib/countries/rules/officeLayout";
import { STATE_IDS } from "@/lib/constants/states";
import type { Bill } from "@/lib/db/types";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { renewUnopposedSupply } from "./automatic";
import { fiscalPeriod, type SupplyPlan } from "./rules";
import { US_APPROPRIATIONS } from "./rules/usAppropriations";
import { enactSupplyBill, loadSupplyDocket, type SupplyBudget, type SupplyScope } from "./service";

describe("national and regional appropriations jurisdictions", () => {
  beforeEach(() => vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1"));
  afterEach(() => vi.unstubAllEnvs());

  it("renews twelve accounts only for Congress across the country registry, all US states, DC and foreign regions", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    const national = ALL_COUNTRY_IDS.map((countryId) => ({
      _id: getNationalBudgetId(countryId),
      countryId,
    }));
    const states = [...STATE_IDS, "DC"].map((_id) => ({ _id, countryId: "US" as const }));
    const regions = [
      { _id: "LON", countryId: "UK" },
      { _id: "BY", countryId: "DE" },
    ] as const;
    memory.seed("federalBudget", national);
    memory.seed("stateBudgets", states);
    memory.seed("regionalBudgets", [...regions]);
    const scopes = [
      ...national.map(({ countryId }) => ({ countryId })),
      ...[...states, ...regions].map(({ countryId, _id }) => ({ countryId, stateId: _id })),
    ] satisfies SupplyScope[];
    const deadline = (scope: SupplyScope) =>
      fiscalPeriod(1, getFiscalCalendarConfig(scope.countryId).startTurnInYear).nextPeriodStart;
    for (const turn of [...new Set(scopes.map(deadline))].sort((a, b) => a - b)) {
      await renewUnopposedSupply(db, turn - 1, "2027-default");
      expect(await renewUnopposedSupply(db, turn - 1, "2027-default")).toBe(0);
    }
    for (const scope of scopes) {
      const docket = await loadSupplyDocket(db, scope, deadline(scope));
      expect(docket.status, JSON.stringify(scope)).toBe("funded");
      if (scope.countryId === "US" && !("stateId" in scope)) {
        expect(docket.packages?.map((p) => p.id)).toEqual(US_APPROPRIATIONS.map((p) => p.id));
        expect(docket.packages?.every((p) => p.status === "funded")).toBe(true);
      } else expect(docket.packages, JSON.stringify(scope)).toBeUndefined();
    }
    for (const name of ["federalBudget", "stateBudgets", "regionalBudgets"]) {
      const rows = await db.collection<SupplyBudget>(name).find({}).toArray();
      for (const row of rows) {
        const expected =
          name === "federalBudget" && row.countryId === "US"
            ? US_APPROPRIATIONS.map((p) => p.id)
            : [undefined];
        expect(
          row.legislativeSupply?.grants.map((grant) => grant.packageId),
          row._id
        ).toEqual(expected);
      }
    }
  });

  it("tables a single bill for a Brazilian NPP legislature with a human president", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    const countryId = "BR";
    const { config, lowerOfficeType, executiveOfficeKey } = resolveCountryOfficeLayout(
      getCountryConfig(countryId, "2027-default")
    );
    expect(executiveOfficeKey).toBeDefined();
    const nppId = new ObjectId();
    memory.seed("federalBudget", [{ _id: countryId, countryId }]);
    memory.seed("npps", [{ _id: nppId, name: "Deputy", countryId, party: "1", retiredAt: null }]);
    memory.seed("electedOfficials", [
      { countryId, officeType: executiveOfficeKey, characterId: new ObjectId() },
      { countryId, officeType: lowerOfficeType, isNPP: true, nppId, seatsHeld: 3 },
    ]);
    expect(await renewUnopposedSupply(db, 4, "2027-default")).toBe(1);
    expect(await renewUnopposedSupply(db, 4, "2027-default")).toBe(0);
    const bills = await db.collection<Bill>("bills").find({ countryId }).toArray();
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({
      category: "appropriations",
      originChamber: config.legislature.lowerChamber.key,
      sponsorId: nppId,
      supplyPlan: { kind: "annual", lines: [] },
    });
    expect(bills[0].supplyPlan).not.toHaveProperty("packageId");
    const deadline = fiscalPeriod(
      4,
      getFiscalCalendarConfig(countryId).startTurnInYear
    ).nextPeriodStart;
    expect(bills[0].supplyPlan?.periodStart).toBe(deadline);
    await renewUnopposedSupply(db, deadline, "2027-default");
    expect((await loadSupplyDocket(db, { countryId }, deadline)).status).toBe("shutdown");
  });

  it("keeps Congress, California and Canada independent through an extension and a late enactment", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("federalBudget", [
      { _id: "federal", countryId: "US" },
      { _id: "CA", countryId: "CA" },
    ]);
    memory.seed("stateBudgets", [{ _id: "CA", countryId: "US" }]);
    const congress = { countryId: "US" } as const;
    const california = { countryId: "US", stateId: "CA" } as const;
    const canada = { countryId: "CA" } as const;
    const period = getFiscalCalendarConfig("US").startTurnInYear;
    const cadPeriod = fiscalPeriod(
      period,
      getFiscalCalendarConfig("CA").startTurnInYear
    ).periodStart;
    const annual: SupplyPlan = { periodStart: period, kind: "annual", lines: [] };
    const status = async (turn: number) => {
      const result = [];
      for (const scope of [congress, california, canada])
        result.push((await loadSupplyDocket(db, scope, turn)).status);
      return result;
    };
    const bridge: SupplyPlan = { ...annual, kind: "continuation" };
    expect(await enactSupplyBill(db, california, period, "california-cr", bridge)).toBe("enacted");
    expect(
      await enactSupplyBill(db, canada, period, "canadian-supply", {
        ...annual,
        periodStart: cadPeriod,
      })
    ).toBe("enacted");
    expect(await status(period)).toEqual(["shutdown", "continuation", "funded"]);
    expect(
      await enactSupplyBill(db, congress, period + 1, "defense", {
        ...annual,
        packageId: "defense",
      })
    ).toBe("enacted");
    expect(await status(period + 4)).toEqual(["partial", "shutdown", "funded"]);
    expect(await enactSupplyBill(db, california, period + 4, "california-supply", annual)).toBe(
      "enacted"
    );
    expect(await status(period + 4)).toEqual(["partial", "funded", "funded"]);
  });
});
