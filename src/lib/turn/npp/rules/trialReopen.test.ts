import { describe, expect, it } from "vitest";
import {
  buildTrialReopenBook,
  chooseTrialReopen,
  inTrialReopen,
  trialIsPaying,
  TRIAL_REOPEN_COOLDOWN_TURNS,
  TRIAL_REOPEN_TURNS,
  type TrialSiteLike,
} from "./trialReopen";

const WORLD = "world-a";
const TURN = 1_000;
let nextId = 0;

const site = (over: Partial<TrialSiteLike> = {}): TrialSiteLike => ({
  _id: String((nextId += 1)).padStart(6, "0"),
  countryId: "US",
  sectorType: "retail",
  strategyId: "standard",
  ...over,
});
const receipt = (profit: number, over: object = {}) => ({
  worldEpoch: WORLD,
  turn: TURN,
  offeredUnits: 100,
  soldUnits: 14,
  revenue: 100,
  profit,
  ...over,
});
const running = (profit = 60, over: Partial<TrialSiteLike> = {}) =>
  site({ producerSettlement: receipt(profit), ...over });
const closed = (over: Partial<TrialSiteLike> = {}) => site({ mothballed: true, ...over });
const peers = (count: number, make = () => running()) => Array.from({ length: count }, make);
const margin = (sites: TrialSiteLike[], candidate = closed()) =>
  buildTrialReopenBook([...sites, candidate], WORLD, TURN).marginFor(candidate, "US");

describe("trial reopening evidence", () => {
  it("reads the margin of comparable running sites", () => {
    expect(margin(peers(3))).toBeCloseTo(0.6);
  });

  it("needs three comparable sites", () => {
    expect(margin(peers(2))).toBeNull();
  });

  it("needs most of them in profit, so one giant cannot carry the rest", () => {
    const giant = running(0, {
      producerSettlement: receipt(600_000, { revenue: 1_000_000 }),
    });
    expect(margin([giant, running(-5), running(-5)])).toBeNull();
  });

  it("needs a real margin", () => {
    expect(margin(peers(3, () => running(9)))).toBeNull();
    expect(margin(peers(3, () => running(10)))).toBeCloseTo(0.1);
  });

  it.each([
    ["another country", { countryId: "CA" }],
    ["another sector", { sectorType: "logistics" }],
    ["another strategy", { strategyId: "ecommerce" }],
  ])("ignores sites in %s", (_label, over) => {
    expect(margin(peers(3, () => running(60, over)))).toBeNull();
  });

  it.each([
    ["an old receipt", { turn: TURN - 2 }],
    ["another world's receipt", { worldEpoch: "world-b" }],
    ["a receipt with no sales", { soldUnits: 0 }],
    ["a receipt with no profit field", { profit: undefined }],
  ])("ignores %s", (_label, over) => {
    const sites = peers(3, () => running(60, { producerSettlement: receipt(60, over) }));
    expect(margin(sites)).toBeNull();
  });

  it("does not count a site still on trial as evidence", () => {
    expect(margin([...peers(2), running(60, { trialReopenedTurn: TURN - 1 })])).toBeNull();
  });

  it("refuses open sites and sites shut by an embargo", () => {
    expect(margin(peers(3), site())).toBeNull();
    expect(margin(peers(3), closed({ embargoSuspended: true }))).toBeNull();
  });
});

describe("trial reopening pace", () => {
  it("leaves a tried site closed until its wait is over", () => {
    const wait = TRIAL_REOPEN_TURNS + TRIAL_REOPEN_COOLDOWN_TURNS;
    expect(margin(peers(3), closed({ trialReopenedTurn: TURN - wait + 1 }))).toBeNull();
    expect(margin(peers(3), closed({ trialReopenedTurn: TURN - wait }))).not.toBeNull();
  });

  it("allows one trial per ten running sites, and always at least one", () => {
    for (const [count, places] of [
      [3, 1],
      [19, 1],
      [20, 2],
      [35, 3],
    ] as const) {
      const waiting = peers(6, () => closed());
      const book = buildTrialReopenBook([...peers(count), ...waiting], WORLD, TURN);
      let opened = 0;
      for (const candidate of waiting) {
        if (book.marginFor(candidate, "US") == null) continue;
        book.claim(candidate, "US");
        opened += 1;
      }
      expect(opened, `${count} running sites`).toBe(places);
    }
  });

  it("counts trials already running against the limit", () => {
    expect(margin([...peers(10), running(-5, { trialReopenedTurn: TURN - 3 })])).toBeNull();
  });

  it("holds one place for a site however often its company is decided again", () => {
    const [first, second, third] = [closed(), closed(), closed()];
    const book = buildTrialReopenBook([...peers(20), first, second, third], WORLD, TURN);
    book.claim(first, "US");
    book.claim(first, "US");
    expect(book.marginFor(first, "US")).not.toBeNull();
    expect(book.marginFor(second, "US")).not.toBeNull();
    book.claim(second, "US");
    expect(book.marginFor(third, "US")).toBeNull();
  });
});

describe("choosing which site to try", () => {
  const book = (sites: TrialSiteLike[]) => buildTrialReopenBook(sites, WORLD, TURN);

  it("prefers a site never tried, then the better market, then the lower id", () => {
    const market = [...peers(3), ...peers(3, () => running(20, { sectorType: "logistics" }))];
    const triedBefore = closed({ trialReopenedTurn: 1 });
    const poorer = closed({ sectorType: "logistics" });
    const first = closed();
    const second = closed();
    const evidence = book(market);
    expect(chooseTrialReopen([triedBefore, poorer], evidence, "US")).toBe(poorer);
    expect(chooseTrialReopen([poorer, second, first], evidence, "US")).toBe(first);
  });

  it("returns nothing when no site qualifies", () => {
    expect(chooseTrialReopen([closed()], book([]), "US")).toBeNull();
  });
});

describe("judging a trial", () => {
  it("runs for its full term", () => {
    expect(inTrialReopen({ trialReopenedTurn: TURN }, TURN + TRIAL_REOPEN_TURNS - 1)).toBe(true);
    expect(inTrialReopen({ trialReopenedTurn: TURN }, TURN + TRIAL_REOPEN_TURNS)).toBe(false);
    expect(inTrialReopen({}, TURN)).toBe(false);
  });

  it("protects a reopened site only while it sells at a profit", () => {
    const tried = (over: object) =>
      site({ trialReopenedTurn: 1, producerSettlement: receipt(5, over) });
    expect(trialIsPaying(tried({}), WORLD, TURN)).toBe(true);
    expect(trialIsPaying(tried({ profit: 0 }), WORLD, TURN)).toBe(false);
    expect(trialIsPaying(tried({ soldUnits: 0 }), WORLD, TURN)).toBe(false);
    expect(trialIsPaying(tried({ turn: TURN - 2 }), WORLD, TURN)).toBe(false);
    expect(trialIsPaying(running(5), WORLD, TURN)).toBe(false);
    expect(trialIsPaying(tried({}), null, TURN)).toBe(false);
  });
});
