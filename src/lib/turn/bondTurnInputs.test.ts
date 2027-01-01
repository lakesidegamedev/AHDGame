import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Bond } from "@/lib/db/types";
import { loadBondCorporations } from "./bondTurnInputs";
import { createSovereignMaturityPlanner } from "./bondTurnSovereignPlan";

const bankId = new ObjectId();
const stored = {
  _id: bankId,
  name: "Bank holder",
  countryId: "CA",
  liquidCurrencyCode: "CAD",
  liquidCapital: 0,
  bankCharter: { status: "active", currency: "CAD", cashReserves: 0 },
};

/** Returns only projected fields, as the real driver does. */
const db = {
  collection: () => ({
    find: (_filter: unknown, options: { projection: Record<string, 1> }) => ({
      toArray: async () => [
        Object.fromEntries(
          Object.entries(stored).filter(([key]) => key === "_id" || options.projection[key])
        ),
      ],
    }),
  }),
} as unknown as Db;

describe("loadBondCorporations", () => {
  it("pays a matured bank prop-book bond into bank reserves, not company cash", async () => {
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "CA",
      currencyCode: "CAD",
      couponRate: 0.05,
      publicFloat: 0,
      holders: [{ corporationId: bankId, units: 10, bankPropBook: true }],
    } as unknown as Bond;

    const corporations = await loadBondCorporations(db, [bond]);
    const { buildSovereignMaturityPlan } = createSovereignMaturityPlanner({
      gameState: null,
      authoritativeRates: new Map([["CAD", 1.37]]),
      maturityWave: {} as never,
      poolCashPerFaceByCountry: new Map(),
      fxByCurrency: new Map([["CAD", 1.37]]),
      forexEnabled: true,
      turn: 1,
      now: new Date(0),
      corpMap: new Map(corporations.map((c) => [c._id.toString(), c])),
      fundLedgerCurrency: () => null,
    });
    const plan = buildSovereignMaturityPlan(bond);

    expect(plan?.holderLegs.map((leg) => leg.path)).toEqual(["bankCharter.cashReserves"]);
    expect(plan?.maturityEntries[0]?.meta).toMatchObject({ bankPropBook: true });
  });
});
