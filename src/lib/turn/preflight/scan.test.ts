import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { isFundedTurn, scanTurnPreflight } from "./scan";

const config = { producerMarketLiveFromTurn: 50 };
const gameState = { preset: "2019-default" };

function seededWorld() {
  const memory = createInMemoryDb();
  memory.seed("federalBudget", [
    { _id: "us", countryId: "US", currencyCode: "USD" },
    { _id: "de", countryId: "DE", currencyCode: "EUR" },
  ]);
  memory.seed("exchangeRates", [
    { currencyCode: "USD", rate: 1 },
    { currencyCode: "EUR", rate: 1.1 },
  ]);
  memory.seed("centralBanks", [
    { _id: "us-bank", countryId: "US", externalBroadMoney: 100 },
    { _id: "mx-orphan", countryId: "MX", externalBroadMoney: 500 },
  ]);
  return memory as unknown as Db;
}

describe("scanTurnPreflight", () => {
  it("names the bank that holds money for a country outside the world", async () => {
    const findings = await scanTurnPreflight(seededWorld(), {
      turn: 60,
      config,
      gameState,
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "central-bank-country-not-in-world",
        severity: "block",
        subject: "centralBanks/mx-orphan",
      }),
    ]);
  });

  it("returns nothing before the funded market is live", async () => {
    expect(await scanTurnPreflight(seededWorld(), { turn: 49, config, gameState })).toEqual([]);
  });

  it("returns nothing when this turn skips the corporation phase", async () => {
    expect(
      await scanTurnPreflight(seededWorld(), {
        turn: 60,
        config,
        gameState,
        corporationPhaseRuns: false,
      })
    ).toEqual([]);
  });

  it("returns nothing when the world has no live funded turn", async () => {
    expect(
      await scanTurnPreflight(seededWorld(), { turn: 60, config: {}, gameState: null })
    ).toEqual([]);
  });

  it("is calm when every bank's currency has an observed rate", async () => {
    const memory = createInMemoryDb();
    memory.seed("federalBudget", [{ _id: "us", countryId: "US", currencyCode: "USD" }]);
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    memory.seed("centralBanks", [{ _id: "us-bank", countryId: "US", externalBroadMoney: 100 }]);
    await expect(
      scanTurnPreflight(memory as unknown as Db, { turn: 60, config, gameState })
    ).resolves.toEqual([]);
  });

  it("blocks a budget country whose currency has no observed rate", async () => {
    const memory = createInMemoryDb();
    memory.seed("federalBudget", [
      { _id: "us", countryId: "US", currencyCode: "USD" },
      { _id: "zz", countryId: "ZZ", currencyCode: "ZZX" },
    ]);
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    memory.seed("centralBanks", []);
    const findings = await scanTurnPreflight(memory as unknown as Db, {
      turn: 60,
      config,
      gameState,
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "budget-country-currency-no-rate",
        severity: "block",
        subject: "federalBudget/ZZ",
      }),
    ]);
  });
});

describe("isFundedTurn", () => {
  it("is true from the live-from turn onward", () => {
    expect(isFundedTurn(49, config)).toBe(false);
    expect(isFundedTurn(50, config)).toBe(true);
    expect(isFundedTurn(51, config)).toBe(true);
  });

  it("is false without a live-from turn", () => {
    expect(isFundedTurn(60, {})).toBe(false);
    expect(isFundedTurn(60, null)).toBe(false);
  });
});
