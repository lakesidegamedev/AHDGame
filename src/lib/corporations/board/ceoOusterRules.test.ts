import { describe, expect, it } from "vitest";
import {
  CEO_OUSTER_COOLDOWN_TURNS,
  CEO_OUSTER_DESCRIPTIONS,
  CEO_OUSTER_PRICE_MULTIPLIER,
  CEO_OUSTER_PRICE_PENALTY_TURNS,
  buildCeoOusterNews,
  ceoOusterCooldownRemaining,
  ceoOusterPriceMultiplier,
  pickCeoOusterDescription,
  recordCeoOusterCooldown,
} from "./ceoOusterRules";

const baseSituation = {
  ceoName: "Alex Morgan",
  ayes: 1,
  nos: 2,
  formerCeoCanReturn: true,
  currentTurn: 10,
};

describe("CEO ouster rules", () => {
  it("contains 30 unique descriptions with no em or en dashes", () => {
    expect(CEO_OUSTER_DESCRIPTIONS).toHaveLength(30);
    expect(new Set(CEO_OUSTER_DESCRIPTIONS).size).toBe(30);
    for (const description of CEO_OUSTER_DESCRIPTIONS) {
      expect(description).not.toMatch(/[\u2013\u2014]/);
      expect(description.length).toBeGreaterThan(30);
    }
  });

  it("selects a situation description and fills every placeholder", () => {
    const distress = pickCeoOusterDescription({
      ...baseSituation,
      liquidCapital: -500,
      financialDistressSinceTurn: 4,
      seed: "distress-seed",
    });
    expect(distress).not.toContain("{");
    expect(distress.toLowerCase()).toMatch(/cash|distress|insolvent|money/);

    const losses = pickCeoOusterDescription({
      ...baseSituation,
      earningsHistory: [500, -1200],
      seed: "loss-seed",
    });
    expect(losses).not.toContain("{");
    expect(losses.toLowerCase()).toMatch(/loss/);

    const price = pickCeoOusterDescription({
      ...baseSituation,
      earningsHistory: [500, 600],
      sharePrice: 70,
      fundamentalSharePrice: 100,
      seed: "price-seed",
    });
    expect(price).not.toContain("{");
    expect(price.toLowerCase()).toMatch(/share|stock/);
  });

  it("builds the required headline, vote line and consequences", () => {
    const news = buildCeoOusterNews("Acme Corp", {
      ...baseSituation,
      earningsHistory: [500, -1200],
    });
    expect(news.title).toBe("Acme Corp CEO OUSTED BY BOARD OF DIRECTORS");
    expect(news.content.startsWith("Ayes: 1, Nos: 2.")).toBe(true);
    expect(news.content).toContain("5% penalty for the next 20 turns");
    expect(news.content).toContain("cannot return to the company as CEO for 48 turns");
    expect(news.content).toContain("interim CEO");
    expect(news.content).not.toMatch(/[\u2013\u2014]/);
  });

  it("omits the return ban for a non-character removal", () => {
    const news = buildCeoOusterNews("Acme Corp", {
      ...baseSituation,
      formerCeoCanReturn: false,
      earningsHistory: [500, 600],
    });
    expect(news.content).not.toContain("cannot return");
    expect(news.content).toContain("5% penalty for the next 20 turns");
  });

  it("records and expires the 48-turn cooldown", () => {
    const cooldowns = recordCeoOusterCooldown({ old: 5, active: 60 }, "removed", 10);
    expect(cooldowns).toEqual({
      active: 60,
      removed: 10 + CEO_OUSTER_COOLDOWN_TURNS,
    });
    expect(ceoOusterCooldownRemaining({ ceoOusterCooldowns: cooldowns }, "removed", 10)).toBe(48);
    expect(ceoOusterCooldownRemaining({ ceoOusterCooldowns: cooldowns }, "removed", 57)).toBe(1);
    expect(ceoOusterCooldownRemaining({ ceoOusterCooldowns: cooldowns }, "removed", 58)).toBe(0);
  });

  it("applies the 5% price penalty for 20 turns only", () => {
    const penalty = { multiplier: CEO_OUSTER_PRICE_MULTIPLIER, untilTurn: 30 };
    expect(CEO_OUSTER_PRICE_PENALTY_TURNS).toBe(20);
    expect(ceoOusterPriceMultiplier(penalty, 10)).toBe(0.95);
    expect(ceoOusterPriceMultiplier(penalty, 29)).toBe(0.95);
    expect(ceoOusterPriceMultiplier(penalty, 30)).toBe(1);
    expect(ceoOusterPriceMultiplier(null, 10)).toBe(1);
  });
});
