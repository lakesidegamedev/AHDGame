import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { isFtaActive, loadActiveFtaPairs } from "@/lib/tariffs/ftaOverrides";
import { planEuroSettlement } from "@/lib/currency/euro/rules";
import {
  leaveTreaty,
  poolingSince,
  type EuropeanTreatyId,
  type IntegrationLadder,
} from "./rules/integrationLadder";
import { mayTakeTreatyAction } from "./rules/treatyDecisions";

function inForce(
  parties: string[],
  ids: EuropeanTreatyId[],
  effectiveTurn = 10
): IntegrationLadder {
  return Object.fromEntries(
    ids.map((id) => [
      id,
      { status: "in_force" as const, openedTurn: 1, effectiveTurn, parties, decisions: {} },
    ])
  );
}

async function pairsFor(ladder: IntegrationLadder, preset = "1953-default") {
  const store = createInMemoryDb();
  store.seed("gameState", [
    { _id: "current", preset, currentTurn: 60, europeanLadder: { revision: 1, treaties: ladder } },
  ]);
  return loadActiveFtaPairs(store as unknown as Db);
}

const TO_CURRENCY: EuropeanTreatyId[] = [
  "coal_steel",
  "economic_community",
  "customs_union",
  "monetary_system",
  "single_market",
  "common_currency",
];

describe("what European treaties do", () => {
  it("frees trade between customs union members only", async () => {
    const pairs = await pairsFor(inForce(["DE", "FR", "IT"], ["coal_steel", "customs_union"]));
    expect(isFtaActive(pairs, "DE", "FR")).toBe(true);
    expect(isFtaActive(pairs, "UK", "FR")).toBe(false);
    expect((await pairsFor(inForce(["DE", "FR", "IT"], ["economic_community"]))).size).toBe(0);
    expect(
      (await pairsFor(inForce(["DE", "FR", "IT"], ["customs_union"]), "2027-default")).size
    ).toBe(0);
  });

  it("dates shared defence from the first treaty that pooled it", () => {
    const ladder = {
      ...inForce(["DE", "FR", "IT"], ["defence_community"], 5),
      ...inForce(["DE", "FR", "UK"], ["federal_constitution"], 90),
    };
    const since = poolingSince(ladder, "defence", "western");
    expect(since.get("DE")?.turn).toBe(5);
    expect(since.get("UK")).toEqual({ treaty: "federal_constitution", turn: 90 });
  });

  it("starts a common currency from the treaty, without a date or other founders", () => {
    const input = {
      year: 1961,
      turn: 400,
      preset: "1953-default",
      europeanMembers: [],
      europeanStage: "community" as const,
      consentedCountries: [],
      rates: { EUR: 4.2, FRF: 350 },
    };
    const plan = planEuroSettlement({ ...input, treatyMembers: ["BE", "DE", "FR"] });
    expect(plan.addedCountries.sort()).toEqual(["DE", "FR"]);
    expect(plan.union?.members.FR?.ledgerUnitsPerAnchorUnit).toBeCloseTo(350 / 4.2, 6);
    expect(planEuroSettlement({ ...input, treatyMembers: ["FR"] }).union).toBeUndefined();
    expect(planEuroSettlement(input).union).toBeUndefined();
  });

  it("holds currency members to what the currency rests on, while others stay free to leave", () => {
    const ladder: IntegrationLadder = {
      ...inForce(["DE", "FR", "IT"], TO_CURRENCY),
      ...inForce(["DE", "FR"], ["common_currency"]),
    };
    expect(mayTakeTreatyAction(ladder, "customs_union", "FR", "leave", 90)).toBe(false);
    expect(leaveTreaty(ladder, "common_currency", "FR", 90)).toBe(ladder);
    const after = leaveTreaty(ladder, "coal_steel", "IT", 90);
    expect(after.single_market?.parties).toEqual(["DE", "FR"]);
    expect(after.single_market?.status).toBe("in_force");
    expect(after.common_currency?.status).toBe("in_force");
  });
});
