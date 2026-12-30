import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { BOND_MATURITY_WAVE_WARN_THRESHOLD } from "./rules";
import { isFundedTurn, scanTurnPreflight } from "./scan";

const config = { producerMarketLiveFromTurn: 50 };
const gameState = { preset: "2019-default", worldEpochId: "epoch-1" };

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

  it("is calm when every record the funded turn reads is valid", async () => {
    const memory = createInMemoryDb();
    memory.seed("federalBudget", [{ _id: "us", countryId: "US", currencyCode: "USD" }]);
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    memory.seed("centralBanks", [{ _id: "us-bank", countryId: "US", externalBroadMoney: 100 }]);
    memory.seed("producerEconomyTurns", [
      { _id: "t59", worldEpoch: "epoch-1", turn: 59, status: "settled" },
    ]);
    memory.seed("producerEconomyAccounts", [
      { _id: "w1", worldEpoch: "epoch-1", currency: "USD", cash: 50 },
    ]);
    memory.seed("corporations", [
      { _id: "c1", countryId: "US", liquidCurrencyCode: "USD", liquidCapital: -10 },
    ]);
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

  it("blocks an unsettled producerEconomyTurns record from the same epoch", async () => {
    const memory = createInMemoryDb();
    memory.seed("federalBudget", [{ _id: "us", countryId: "US", currencyCode: "USD" }]);
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    memory.seed("centralBanks", []);
    memory.seed("producerEconomyTurns", [
      { _id: "old", worldEpoch: "other-epoch", turn: 59, status: "frozen" },
      { _id: "t58", worldEpoch: "epoch-1", turn: 58, status: "settled" },
      { _id: "t59", worldEpoch: "epoch-1", turn: 59, status: "frozen" },
    ]);
    const findings = await scanTurnPreflight(memory as unknown as Db, {
      turn: 60,
      config,
      gameState,
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "producer-turn-unsettled",
        severity: "block",
        subject: "producerEconomyTurns/59",
      }),
    ]);
  });

  it("blocks a negative producer wallet and a corporation with missing currency", async () => {
    const memory = createInMemoryDb();
    memory.seed("federalBudget", [{ _id: "us", countryId: "US", currencyCode: "USD" }]);
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    memory.seed("centralBanks", []);
    memory.seed("producerEconomyAccounts", [
      { _id: "w-other", worldEpoch: "other-epoch", currency: "USD", cash: -99 },
      { _id: "w-bad", worldEpoch: "epoch-1", currency: "USD", cash: -5 },
    ]);
    memory.seed("corporations", [
      { _id: "c-bad", countryId: "US", liquidCurrencyCode: "", liquidCapital: 10 },
    ]);
    const findings = await scanTurnPreflight(memory as unknown as Db, {
      turn: 60,
      config,
      gameState,
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "producer-wallet-invalid-cash",
        severity: "block",
        subject: "producerEconomyAccounts/w-bad",
      }),
      expect.objectContaining({
        rule: "corporation-invalid-cash",
        severity: "block",
        subject: "corporations/c-bad",
      }),
    ]);
  });

  it("warns when more than the threshold of unpaid bonds are due", async () => {
    const memory = createInMemoryDb();
    memory.seed("federalBudget", [{ _id: "us", countryId: "US", currencyCode: "USD" }]);
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    memory.seed("centralBanks", []);
    memory.seed(
      "bonds",
      Array.from({ length: BOND_MATURITY_WAVE_WARN_THRESHOLD + 1 }, (_, idx) => ({
        _id: `b-${idx}`,
        matured: false,
        defaulted: false,
        maturityTurn: 60,
      }))
    );
    const findings = await scanTurnPreflight(memory as unknown as Db, {
      turn: 60,
      config,
      gameState,
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "bond-maturity-wave-large",
        severity: "warn",
        subject: "bonds",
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
