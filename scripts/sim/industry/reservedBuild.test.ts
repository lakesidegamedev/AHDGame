import { expect, it } from "vitest";
import { basePriceForEra, sectorCapexBomEntries } from "@/lib/corporations/rules/capexBom";
import {
  quoteReservedBuild,
  confirmReservedBuild,
  closeReservedBuilds,
  type ConstructionBook,
} from "./reservedBuild";
import { CAPACITY_BUILD_CANCEL_REFUND } from "@/lib/constants/capacityEconomy";
import { buildWorkThisTurn } from "@/lib/market/producerMarket/capitalSpendRules";
import { acceleratedBuildWindow } from "@/lib/turn/corporation/sectorTurn/shortageBuildSpeedup";

const history = sectorCapexBomEntries("energy")!.flatMap(({ commodity }) =>
  Array.from({ length: 8 }, (_, i) => ({
    commodity,
    turn: 40 + i,
    globalPrice: basePriceForEra(commodity, 1) * (i === 0 || i === 7 ? 100 : 1),
    nationalPrices: { US: basePriceForEra(commodity, 1) * 2 },
  }))
);
const args = {
  turn: 46,
  countryId: "US",
  siteId: "site",
  owner: "builder",
  history,
  baseTurns: 2,
  plantUnits: 10,
  pricing: {
    sectorType: "energy" as const,
    strategyId: null,
    year: 2027,
    units: 10,
    eraUnitScale: 1,
  },
  queue: [],
};
const q = () => quoteReservedBuild(args);
function book(): ConstructionBook {
  return {
    turn: 46,
    countryId: "US",
    balances: new Map([["builder", 1e12]]),
    projects: new Map(),
    lots: q().needs.map((n, i) => ({
      ...n,
      id: String(i),
      supplier: "mill",
      minimumPrice: n.price,
    })),
  };
}
it("uses exactly six closed prices at the right market scope and freezes physical quantities", () => {
  const a = q();
  expect(a.needs.find((n) => n.commodity === "steel")!.price).toBeCloseTo(
    basePriceForEra("steel", 1)
  );
  expect(a.needs.find((n) => n.commodity === "construction_services")!.price).toBeCloseTo(
    basePriceForEra("construction_services", 1) * 2
  );
  const next = quoteReservedBuild({ ...args, turn: 47 });
  expect(next.total).toBeGreaterThan(a.total);
  expect(next.needs.map((n) => n.units)).toEqual(a.needs.map((n) => n.units));
  expect(() =>
    quoteReservedBuild({ ...args, history: history.filter((r) => r.turn !== 41) })
  ).toThrow();
  expect(() => quoteReservedBuild({ ...args, history: [...history, history[1]] })).toThrow();
});
it("does not reserve at preview, double book, accelerate or charge a second investment buyer", () => {
  const initial = book(),
    a = q();
  const b = confirmReservedBuild(initial, "first", args, a);
  expect(b.balances.get("builder")).toBe(1e12 - a.total);
  expect(b.lots.every((l) => l.units === 0)).toBe(true);
  expect(confirmReservedBuild(b, "first", args, a)).toBe(b);
  expect(() => confirmReservedBuild(b, "second", args, a)).toThrow();
  expect(() => confirmReservedBuild(b, "first", { ...args, owner: "other" }, a)).toThrow();
  const order = b.projects.get("first")!.order;
  expect(buildWorkThisTurn(order, 47)).toBe(0);
  expect(acceleratedBuildWindow(order, 46)).toBeNull();
  const mid = closeReservedBuilds(b, 47);
  expect(mid.balances.get("mill")).toBeCloseTo(a.material / 2);
  expect(closeReservedBuilds(mid, 47)).toEqual(mid);
  const done = closeReservedBuilds(mid, 48);
  expect(done.balances.get("mill")).toBeCloseTo(a.material);
  expect(done.projects.get("first")!.delivered).toBe(10);
  expect(done.projects.get("first")!.order).toEqual(order);
  expect(initial).toEqual(book());
});
it("fails atomically on a missing crew, changed price, stale finish date or insufficient cash", () => {
  const a = q(),
    initial = book();
  const crew = initial.lots.find((l) => l.commodity === "construction_services")!;
  for (const b of [
    { ...initial, lots: initial.lots.filter((l) => l !== crew) },
    { ...initial, balances: new Map() },
  ])
    expect(() => confirmReservedBuild(b, "first", args, a)).toThrow();
  expect(() => confirmReservedBuild(initial, "first", { ...args, baseTurns: 3 }, a)).toThrow();
  expect(() =>
    confirmReservedBuild(
      initial,
      "first",
      { ...args, history: history.map((h) => ({ ...h, globalPrice: 2 * h.globalPrice })) },
      a
    )
  ).toThrow();
  expect(initial).toEqual(book());
});
it("releases only future work on cancellation and keeps the ordinary refund basis", () => {
  const a = q();
  const mid = closeReservedBuilds(confirmReservedBuild(book(), "first", args, a), 47);
  const cancelled = closeReservedBuilds(mid, 47, "first");
  expect(cancelled.balances.get("builder")! - mid.balances.get("builder")!).toBeCloseTo(
    (CAPACITY_BUILD_CANCEL_REFUND * a.total) / 2,
    2
  );
  expect(cancelled.lots.filter((l) => l.turn === 48).every((l) => l.units > 0)).toBe(true);
  expect(cancelled.lots.filter((l) => l.turn === 47).every((l) => l.units === 0)).toBe(true);
  expect(closeReservedBuilds(cancelled, 48).balances.get("mill")).toEqual(mid.balances.get("mill"));
});
