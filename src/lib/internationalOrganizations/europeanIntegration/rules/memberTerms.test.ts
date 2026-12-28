import { describe, expect, it } from "vitest";
import type { Tariff } from "@/lib/db/types/tariff";
import { allianceBetween, alliesOf } from "@/lib/military/allianceBar";
import { BW_FLOATING_BAND, BW_PEGGED_BAND, currencyFloatTerms } from "@/lib/monetary/brettonWoods";
import { buildTradeAffinity } from "@/lib/trade/tradeAffinity";
import type { EuropeanTreatyId, IntegrationLadder } from "./integrationLadder";
import {
  europeanTariffShare,
  europeanTradeTerms,
  sharesForeignPolicy,
  steadyCurrencySince,
} from "./memberTerms";

function inForce(...ids: EuropeanTreatyId[]): IntegrationLadder {
  return Object.fromEntries(
    ids.map((id) => [
      id,
      {
        status: "in_force" as const,
        openedTurn: 1,
        effectiveTurn: 10,
        parties: ["DE", "FR", "IT"],
        joinedTurns: { IT: 40 },
        decisions: {},
      },
    ])
  );
}

const TARIFF = { countryId: "FR", scopeType: "economy_wide", rate: 40 } as Tariff;
const routes = (ladder: IntegrationLadder) =>
  buildTradeAffinity({
    ftaPairs: new Set(),
    blocsByCountry: new Map(),
    tariffs: [TARIFF],
    embargoes: [],
    europeanTrade: europeanTradeTerms(ladder),
  });

describe("trade between treaty members", () => {
  it("frees only coal, iron and steel under the Coal and Steel Community", () => {
    const { importCostMultiplierFor } = routes(inForce("coal_steel"));
    const open = routes({}).importCostMultiplierFor("steel", "DE", "FR");
    expect(open).toBeGreaterThan(1);
    expect(importCostMultiplierFor("steel", "DE", "FR")).toBe(1);
    expect(importCostMultiplierFor("food", "DE", "FR")).toBe(open);
    expect(importCostMultiplierFor("steel", "UK", "FR")).toBe(open);
  });

  it("halves other tariffs in the Economic Community and keeps pooled goods free", () => {
    const terms = europeanTradeTerms(inForce("coal_steel", "economic_community"));
    expect(europeanTariffShare(terms, "food", "DE", "FR")).toBe(0.5);
    expect(europeanTariffShare(terms, "coal", "DE", "FR")).toBe(0);
    expect(europeanTariffShare(terms, "food", "DE", "UK")).toBe(1);
    expect(europeanTariffShare(null, "coal", "DE", "FR")).toBe(1);
  });

  it("draws single market members towards each other's goods", () => {
    const before = routes({}).affinityFor("food", "IT", "DE");
    expect(routes(inForce("single_market")).affinityFor("food", "IT", "DE")).toBeGreaterThan(
      before
    );
    expect(routes(inForce("single_market")).affinityFor("food", "UK", "DE")).toBe(
      routes({}).affinityFor("food", "UK", "DE")
    );
  });
});

describe("acting against a treaty partner", () => {
  const roll = (ladder: IntegrationLadder | null) => ({
    blocs: {},
    preset: "1953-default",
    europeanTreaties: ladder,
  });

  it("bars war under shared defence or foreign policy, even outside a bloc", () => {
    expect(allianceBetween(roll(inForce("defence_community")), "DE", "FR")).toBe(
      "European treaties"
    );
    expect(allianceBetween(roll(inForce("political_community")), "DE", "UK")).toBeNull();
    expect(allianceBetween(roll(inForce("customs_union")), "DE", "FR")).toBeNull();
    expect(allianceBetween(roll(null), "DE", "FR")).toBeNull();
    expect(alliesOf(roll(inForce("political_community")), "DE").mates).toEqual(["FR", "IT"]);
  });

  it("bars embargoes only where foreign policy is shared", () => {
    expect(sharesForeignPolicy(inForce("political_community"), "DE", "FR")).toBe(true);
    expect(sharesForeignPolicy(inForce("defence_community"), "DE", "FR")).toBe(false);
    expect(sharesForeignPolicy(inForce("federal_constitution"), "DE", "UK")).toBe(false);
  });
});

describe("the monetary system", () => {
  const terms = (turn: number, steadySince?: number) =>
    currencyFloatTerms({
      regime: "floating",
      regimeSetAtTurn: 100,
      turn,
      countryId: "FR",
      commandActive: false,
      steadySince,
    });

  it("closes a floating band gradually for members and leaves others alone", () => {
    expect(terms(200)).toEqual({ band: BW_FLOATING_BAND, drift: 1.5 });
    expect(terms(200, 200)).toEqual({ band: BW_FLOATING_BAND, drift: 1 });
    expect(terms(245, 200).band).toBeCloseTo((BW_FLOATING_BAND + BW_PEGGED_BAND) / 2, 10);
    expect(terms(400, 200).band).toBeCloseTo(BW_PEGGED_BAND, 10);
  });

  it("counts from when each member joined", () => {
    const since = steadyCurrencySince(inForce("monetary_system"));
    expect(since.get("DE")).toBe(10);
    expect(since.get("IT")).toBe(40);
    expect(since.has("UK")).toBe(false);
  });
});
