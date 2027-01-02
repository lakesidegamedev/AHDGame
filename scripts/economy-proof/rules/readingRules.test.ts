import { describe, expect, it } from "vitest";
import { isLocalMongoUri, isProofDatabase, planCollectionCopy } from "./captureRules";
import { summarizeTurn, type MarketBook, type SettledPlant } from "./readingRules";

const book = (over: Partial<MarketBook>): MarketBook => ({
  countryId: "US",
  commodity: "steel",
  supply: 10,
  imports: 0,
  exports: 4,
  requested: 6,
  filled: 6,
  requestedBy: { households: 6 },
  filledBy: { households: 6 },
  ...over,
});
const books = [
  book({}),
  book({
    countryId: "UK",
    supply: 0,
    imports: 4,
    exports: 0,
    requested: 8,
    filled: 4,
    requestedBy: { households: 8 },
    filledBy: { households: 4 },
  }),
];
const plants: SettledPlant[] = Array.from({ length: 20 }, (_, i) => ({
  sectorType: "manufacturing",
  producerSettlement: {
    capacityUnits: 10,
    producedUnits: i === 0 ? 0 : 5,
    revenue: 10,
    profit: i < 5 ? -1 : 2,
  },
}));

describe("summarizeTurn", () => {
  it("reads market and plant figures", () => {
    const { metrics, residuals } = summarizeTurn(
      7,
      { turn: 7, clearingPrices: { steel: 3 }, books },
      plants,
      [{ cash: 5 }]
    );
    expect(metrics["share.losing"]).toBe(0.25);
    expect(metrics["share.losing:manufacturing"]).toBe(0.25);
    expect(metrics["share.idle"]).toBe(0.05);
    expect(metrics["share.capacityUsed"]).toBeCloseTo((19 * 0.5) / 20);
    expect(metrics["share.margin"]).toBeCloseTo(25 / 200);
    expect(metrics["share.householdFill"]).toBeCloseTo(10 / 14);
    expect(metrics["level.price:steel"]).toBe(3);
    expect(Object.values(residuals).every((value) => value === 0)).toBe(true);
  });

  it("catches goods that came from nowhere", () => {
    const leaked = [book({ filled: 7, filledBy: { households: 7 } }), books[1]];
    const { residuals } = summarizeTurn(7, { turn: 7, books: leaked }, [], []);
    expect(residuals.nothingFromNowhere).toBeGreaterThan(0.1);
  });

  it("catches imports nobody exported and wallets below zero", () => {
    const { residuals } = summarizeTurn(
      7,
      { turn: 7, books: [book({ imports: 1 })] },
      [],
      [{ cash: -5 }, { cash: 5 }]
    );
    expect(residuals.importsEqualExports).toBeGreaterThan(0);
    expect(residuals.walletsBelowZero).toBe(0.5);
  });
});

describe("capture rules", () => {
  it("never copies people, support or moderation data", () => {
    for (const name of ["users", "tickets", "discord_messages", "securityTelemetry", "altLinks"])
      expect(planCollectionCopy(name, 10, 500)).toEqual({ mode: "skip", reason: "private" });
  });

  it("never copies player mail, sign-in links or device and agent keys", () => {
    for (const name of ["playerMail", "nativePushDevices", "agent_tokens", "identityLinks"])
      expect(planCollectionCopy(name, 10, 500)).toEqual({ mode: "skip", reason: "private" });
  });

  it("copies state whole and long history as a recent window", () => {
    expect(planCollectionCopy("corporateSectors", 200e6, 500)).toEqual({ mode: "whole" });
    expect(planCollectionCopy("corporationHistory", 4e9, 500)).toEqual({
      mode: "recent",
      fromTurn: 450,
    });
  });

  it("only writes to proof worlds on this machine", () => {
    expect(isProofDatabase("a-house-divided")).toBe(false);
    expect(isLocalMongoUri("mongodb://127.0.0.1:27118/x")).toBe(true);
    expect(isLocalMongoUri("mongodb://127.0.0.1@db.example.com:27017/x")).toBe(false);
    expect(isLocalMongoUri("mongodb+srv://localhost/x")).toBe(false);
  });
});
