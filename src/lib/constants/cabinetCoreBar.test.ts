import { describe, expect, it } from "vitest";
import { getCabinetMechanics } from "./cabinetMechanics";
import { getMinisterialOrders } from "./cabinetOrders";
import { getCabinetPositions } from "./cabinetPositions";
import { RP_ACTIVE_COUNTRIES } from "@/lib/world/rp/rpModeManifest";

/**
 * The bar for the core countries: every minister has at least two orders and one
 * policy setting. cabinetPowersCoverage.test.ts holds every country to a lower
 * one. The lists below may only shrink. Do not add to them to pass.
 */
const SEATS_WITHOUT_A_SETTING = [
  "CN:minister_of_foreign_affairs",
  "CN:premier",
  "CN:state_councillor",
  "CN:vice_premier",
  "DE:defense_minister",
  "DE:economy_minister",
  "DE:education_minister",
  "DE:environment_minister",
  "DE:foreign_minister",
  "DE:health_minister",
  "DE:interior_minister",
  "DE:justice_minister",
  "DE:labour_minister",
  "DE:transport_minister",
  "JP:chief_cabinet_secretary",
  "UK:agriculture_secretary",
  "UK:northern_ireland",
  "UK:scotland",
  "UK:wales",
];

/**
 * Countries where every order is also another country's order. Each needs its own
 * cabinet. Russia is here only because Ukraine still borrows its orders.
 */
const COUNTRIES_ON_SHARED_ORDERS = [
  "AU",
  "BR",
  "FR",
  "IN",
  "IR",
  "IT",
  "KR",
  "MX",
  "RU",
  "SA",
  "TR",
  "TW",
  "UKR",
  "ZA",
];

/** Orders cannot move approval yet, so an order that lists nothing else does nothing. */
const UNROUTED = "governmentApproval";
const ORDERS_THAT_DO_NOTHING = [
  "DE:defense_minister:de_national_defence_review",
  "UK:chief_whip:whip_panic_bill_support",
  "UK:defence_secretary:national_defence_review",
  "UK:deputy_prime_minister:government_coordination_drive",
  "UK:foreign_secretary:emergency_humanitarian_response",
  "UK:levelling_secretary:community_regeneration_fund",
  "UK:northern_ireland:ni_community_relations_initiative",
  "UK:scotland:scotland_community_initiative",
  "UK:wales:wales_community_initiative",
];

/** Runs its own console with agents and operations instead of orders. */
const OWN_CONSOLE = "director_of_intelligence";

const seats = RP_ACTIVE_COUNTRIES.flatMap((countryId) =>
  getCabinetPositions(countryId)
    .filter((position) => position.id !== OWN_CONSOLE)
    .map((position) => ({
      countryId,
      label: `${countryId}:${position.id}`,
      orders: getMinisterialOrders(countryId, position.id),
      mechanics: getCabinetMechanics(countryId, position.id),
    }))
);

describe("core country cabinets", () => {
  it("gives every minister at least two orders", () => {
    expect(seats.filter((s) => s.orders.length < 2).map((s) => s.label)).toEqual([]);
  });

  it("gives every minister a policy setting, apart from the known list", () => {
    const missing = seats
      .filter(
        ({ mechanics: m }) => !(m && (m.tierSetting || m.tierSettings?.length || m.allocation))
      )
      .map((s) => s.label);
    expect(missing.sort()).toEqual(SEATS_WITHOUT_A_SETTING);
  });

  it("gives every order an effect that lands, apart from the known list", () => {
    // cabinetPowersCoverage.test.ts already proves each routed effect reaches a metric.
    const idle = seats.flatMap(({ label, orders }) =>
      orders
        .filter((o) => !o.effects.some((e) => e.modifier !== 0 && e.metric !== UNROUTED))
        .map((o) => `${label}:${o.id}`)
    );
    expect(idle.sort()).toEqual(ORDERS_THAT_DO_NOTHING);
  });

  it("never repeats an order id inside a country", () => {
    const repeated = RP_ACTIVE_COUNTRIES.flatMap((countryId) => {
      const ids = seats
        .filter((s) => s.countryId === countryId)
        .flatMap((s) => s.orders.map((order) => order.id));
      return ids.filter((id, i) => ids.indexOf(id) !== i).map((id) => `${countryId}:${id}`);
    });
    expect(repeated).toEqual([]);
  });

  it("records which countries still share another country's orders", () => {
    const orderIds = (countryId: string) =>
      new Set(
        seats
          .filter((s) => s.countryId === countryId)
          .flatMap((s) => s.orders.map((order) => order.id))
      );
    const shared = RP_ACTIVE_COUNTRIES.filter((countryId) => {
      const elsewhere = new Set(
        RP_ACTIVE_COUNTRIES.filter((other) => other !== countryId).flatMap((o) => [...orderIds(o)])
      );
      return [...orderIds(countryId)].every((id) => elsewhere.has(id));
    });
    expect([...shared].sort()).toEqual(COUNTRIES_ON_SHARED_ORDERS);
  });
});
