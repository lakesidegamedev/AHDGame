import { describe, expect, it } from "vitest";
import { resolveCabinetRoster, resolveDepartment } from "@/lib/cabinet/rosterEra";
import { getAllCabinetMechanics } from "./cabinetMechanics";
import { getMinisterialOrders } from "./cabinetOrders";
import { getCabinetPositions } from "./cabinetPositions";
import {
  mechanicsForYear,
  ordersForYear,
  postCommandNameBand,
} from "@/lib/cabinet/rules/postCommandCabinet";
import { POST_COMMAND_SEAT_TEXT } from "./postCommandCabinet";

const COUNTRIES = ["RU", "UKR", "BLR", "BAL", "PL", "CS", "HU", "RO", "BG", "YU"];
const HEADS = ["generalSecretary", "firstSecretary", "president"];
const SOVIET = ["gosplan", "gosbank", "soviet", "ussr", "republic", "the plan", "collective-farm"];

function visibleText(countryId: string, year: number): string[] {
  const text = resolveCabinetRoster(getCabinetPositions(countryId), year).map((p) => p.name);
  for (const base of Object.values(getAllCabinetMechanics(countryId))) {
    const m = mechanicsForYear(countryId, base, year);
    text.push(resolveDepartment(m, year));
    for (const metric of m.nationalMetrics) text.push(metric.label);
    for (const lever of [m.tierSetting, m.regionalTarget, m.emergency])
      if (lever) text.push(lever.name, lever.description);
    for (const option of m.tierSetting?.options ?? []) text.push(option.label, option.description);
    const orders = getMinisterialOrders(countryId, m.positionId);
    for (const order of ordersForYear(countryId, m.positionId, orders, year))
      text.push(order.name, order.description);
  }
  return text;
}

describe("former Soviet-pattern cabinets", () => {
  it.each(COUNTRIES)("%s has no Soviet wording in 2027", (countryId) => {
    const found = visibleText(countryId, 2027).filter((line) =>
      SOVIET.some((word) => line.toLowerCase().includes(word))
    );
    expect(found).toEqual([]);
  });

  it("keeps the Soviet council in 1953", () => {
    const names = resolveCabinetRoster(getCabinetPositions("RU"), 1953).map((p) => p.name);
    expect(names).toContain("Chairman of the State Planning Committee (Gosplan)");
    expect(visibleText("RU", 1953)).toContain("Credit Plan");
  });

  it("changes wording only, never ids or effects", () => {
    for (const countryId of COUNTRIES) {
      for (const base of Object.values(getAllCabinetMechanics(countryId))) {
        const m = mechanicsForYear(countryId, base, 2027);
        const effects = (x: typeof base) => [
          x.tierSetting?.options.map((o) => [o.id, o.effects]),
          x.regionalTarget?.effects,
          x.emergency?.effects,
        ];
        expect(effects(m)).toEqual(effects(base));
      }
    }
  });

  it("gives Russia the titles in the shared table", () => {
    for (const position of getCabinetPositions("RU")) {
      const band = (position.namesByYear ?? []).filter((b) => b.from >= 1992);
      expect(band, position.id).toEqual(postCommandNameBand(position.id));
    }
    for (const m of Object.values(getAllCabinetMechanics("RU"))) {
      const band = (m.departmentByYear ?? []).filter((b) => b.from >= 1992);
      expect(band[0]?.name, m.positionId).toBe(POST_COMMAND_SEAT_TEXT[m.positionId]?.department);
    }
  });

  it("only rewords levers and orders that exist", () => {
    const mechanics = getAllCabinetMechanics("RU");
    for (const [id, text] of Object.entries(POST_COMMAND_SEAT_TEXT)) {
      const base = mechanics[HEADS.includes(id) ? "premier" : id];
      const options = base.tierSetting?.options.map((o) => o.id) ?? [];
      const orders = getMinisterialOrders("RU", base.positionId).map((o) => o.id);
      for (const option of Object.keys(text.options ?? {})) expect(options, id).toContain(option);
      for (const order of Object.keys(text.orders ?? {})) expect(orders, id).toContain(order);
      if (text.region) expect(base.regionalTarget, id).toBeDefined();
      if (text.emergency) expect(base.emergency, id).toBeDefined();
    }
  });
});
