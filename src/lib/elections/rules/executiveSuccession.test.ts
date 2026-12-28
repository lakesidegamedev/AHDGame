import { describe, expect, it } from "vitest";
import { COUNTRY_CONFIGS, COUNTRY_ORDER, getCountryConfig } from "@/lib/constants/countries";
import { RU_RUSSIAN_1991 } from "@/lib/countries/ru/russian1991Config";
import { getPresetEnablementCountries } from "@/lib/admin/seed/seedCountryGameStates";
import { PM_VACANCY_DEADLINE_TURNS, SEED_PRESET_IDS } from "@/lib/constants/turnTime";
import {
  getSuccessionRule,
  getSuccessionRuleKeys,
  openExecutiveVacancy,
  successionRuleKey,
  successionStage,
} from "./executiveSuccession";

describe("succession table", () => {
  it("has a rule for every registered country under its default government type", () => {
    for (const id of COUNTRY_ORDER) {
      expect(() => getSuccessionRule(id, COUNTRY_CONFIGS[id].governmentType), id).not.toThrow();
    }
  });

  it("falls back to the system default for a country that changed system at runtime", () => {
    expect(getSuccessionRule("CA", "presidential")).toMatchObject({
      office: "president",
      actingOffice: null,
      fill: "direct_election",
    });
    expect(getSuccessionRule("CN", "parliamentaryRepublic")).toMatchObject({
      office: "primeMinister",
      fill: "government_formation",
    });
    expect(getSuccessionRule("UK", "onePartyState").fill).toBe("party_vote");
  });

  it("still throws for a government type that is not a system at all", () => {
    expect(() => getSuccessionRule("UK", "monarchy")).toThrow(/No executive succession rule/);
  });

  it("gives every system default a fill deadline at or after the acting period", () => {
    for (const type of [
      "presidential",
      "parliamentaryMonarchy",
      "parliamentaryRepublic",
      "onePartyState",
    ] as const) {
      const rule = getSuccessionRule("CA", type);
      expect(rule.fillWithinTurns, type).toBeGreaterThanOrEqual(rule.actingTurns);
    }
  });

  it("never lets the fill deadline come before the acting period ends", () => {
    for (const key of getSuccessionRuleKeys()) {
      const [country, type] = key.split(":") as [string, string];
      const rule = getSuccessionRule(country, type);
      expect(rule.fillWithinTurns, key).toBeGreaterThanOrEqual(rule.actingTurns);
    }
  });

  it("gives parliamentary formation the same window as the vacancy auto-snap", () => {
    expect(getSuccessionRule("UK", "parliamentaryMonarchy").fillWithinTurns).toBe(
      PM_VACANCY_DEADLINE_TURNS
    );
  });

  it("makes the vice president permanent in Brazil and Nigeria and the prime minister act in France", () => {
    expect(getSuccessionRule("BR", "presidential")).toMatchObject({
      fill: "deputy_permanent",
      actingOffice: "vicePresident",
    });
    expect(getSuccessionRule("NG", "presidential").fill).toBe("deputy_permanent");
    expect(getSuccessionRule("FR", "presidential")).toMatchObject({
      fill: "direct_election",
      actingOffice: "primeMinister",
    });
  });
});

describe("vacancy timetable", () => {
  const rule = getSuccessionRule("FR", "presidential");

  it("computes acting and fill deadlines from the vacancy turn", () => {
    const vacancy = openExecutiveVacancy(rule, 100);
    expect(vacancy.actingUntilTurn).toBe(100 + rule.actingTurns);
    expect(vacancy.fillByTurn).toBe(100 + rule.fillWithinTurns);
  });

  it("moves from acting to awaiting a fill to overdue", () => {
    const vacancy = openExecutiveVacancy(rule, 100);
    expect(successionStage(vacancy, 100)).toBe("acting");
    expect(successionStage(vacancy, vacancy.actingUntilTurn)).toBe("acting");
    expect(successionStage(vacancy, vacancy.actingUntilTurn + 1)).toBe("awaiting_fill");
    expect(successionStage(vacancy, vacancy.fillByTurn)).toBe("awaiting_fill");
    expect(successionStage(vacancy, vacancy.fillByTurn + 1)).toBe("overdue");
  });
});

describe("succession table coverage by era", () => {
  it("has a rule for every country and government type each shipping preset can produce", () => {
    const missing: string[] = [];
    for (const preset of SEED_PRESET_IDS) {
      for (const id of getPresetEnablementCountries(preset) ?? []) {
        if (id === "US") continue;
        const types = new Set([getCountryConfig(id, preset).governmentType]);
        const settled = id === "RU" && preset === "1991-default";
        if (settled && RU_RUSSIAN_1991.config?.governmentType) {
          types.add(RU_RUSSIAN_1991.config.governmentType);
        }
        for (const type of types) {
          try {
            getSuccessionRule(id, type);
          } catch {
            missing.push(`${preset} ${successionRuleKey(id, type)}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe("deputyUnavailableRule", () => {
  it("sends a permanent-deputy presidency to a special election", async () => {
    const { deputyUnavailableRule } = await import("./executiveSuccession");
    const base = getSuccessionRule("US", "presidential");
    expect(base.fill).toBe("deputy_permanent");
    const rule = deputyUnavailableRule(base);
    expect(rule).toMatchObject({
      office: "president",
      fill: "direct_election",
      actingOffice: null,
    });
    expect(rule.fillWithinTurns).toBeGreaterThan(rule.actingTurns);
  });

  it("leaves every other rule alone", async () => {
    const { deputyUnavailableRule } = await import("./executiveSuccession");
    const fr = getSuccessionRule("FR", "presidential");
    expect(deputyUnavailableRule(fr)).toBe(fr);
  });
});
