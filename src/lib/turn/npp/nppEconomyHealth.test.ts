/**
 * Do computer-run companies still cope with the economy?
 *
 * These run the real market and the real NPP company pass together for weeks of
 * turns and check outcomes a player would notice: companies earn, recover and
 * grow. They fail when a market change leaves NPP rules reading a signal that no
 * longer means what it did, and when an NPP change breaks a rule outright.
 *
 * When one fails, fix the NPP rule that stopped coping. Loosen a bound only if
 * the new outcome is one you would want players to see.
 */
import { describe, expect, it } from "vitest";
import {
  runNppEconomyLoop,
  type LoopCompany,
  type LoopOptions,
  type LoopTurn,
} from "./__tests__/__fixtures__/nppEconomyLoop";
import { TRIAL_REOPEN_COOLDOWN_TURNS, TRIAL_REOPEN_TURNS } from "./rules/trialReopen";

const DAY = 24;
/** Turns until every company has had its slot to open or close a site. */
const SLOT_CYCLE = 8;

const many = (count: number, make: (n: number) => LoopCompany): LoopCompany[] =>
  Array.from({ length: count }, (_, n) => make(n));
const playerFarms = (count: number) =>
  many(count, (n) => ({ name: `Farm ${n}`, run: "player", sites: [{ lane: "agriculture" }] }));
const playerStores = (count: number) =>
  many(count, (n) => ({ name: `Shop ${n}`, run: "player", sites: [{ lane: "retail" }] }));
const nppFarms = (count: number) =>
  many(count, (n) => ({
    name: `Agri ${n}`,
    run: "npp",
    sites: [{ lane: "agriculture" }, { lane: "agriculture" }],
  }));
const closedChain = (
  over: Partial<LoopCompany> & { name?: string; costScale?: number; stores?: number } = {}
): LoopCompany => ({
  name: over.name ?? "Chain",
  run: over.run ?? "npp",
  ...(over.cash != null ? { cash: over.cash } : {}),
  sites: Array.from({ length: over.stores ?? 3 }, () => ({
    lane: "retail",
    closed: true,
    costScale: over.costScale ?? 1,
  })),
});
/** Profitable stores that carry far more than they sell, as live retail does. */
const thinSalesRetail = (companies: LoopCompany[], turns: number): LoopOptions => ({
  turns,
  demandInFarms: () => 2,
  companies: [...playerFarms(3), ...playerStores(8), ...companies],
});

const sum = (history: LoopTurn[], name: string, field: "profit" | "revenue") =>
  history.reduce((total, turn) => total + (turn[name]?.[field] ?? 0), 0);
const openCounts = (history: LoopTurn[], name: string) => history.map((turn) => turn[name]!.open);
/** Lengths of each unbroken spell a site was open. */
const openSpells = (history: LoopTurn[], name: string): number[] => {
  const spells: number[] = [];
  const running = new Map<string, number>();
  for (const turn of history) {
    const open = new Set(turn[name]!.openIds);
    for (const id of open) running.set(id, (running.get(id) ?? 0) + 1);
    for (const [id, length] of running) {
      if (open.has(id)) continue;
      spells.push(length);
      running.delete(id);
    }
  }
  return [...spells, ...running.values()];
};

describe("a company that closed everything", () => {
  it("reopens beside profitable rivals, keeps what pays, and earns like them", async () => {
    const history = await runNppEconomyLoop(thinSalesRetail([closedChain()], 150));
    const firstOpen = openCounts(history, "Chain").findIndex((open) => open > 0);
    expect(firstOpen, "never reopened a store beside profitable rivals").toBeGreaterThan(-1);
    expect(firstOpen, "took too long to reopen its first store").toBeLessThanOrEqual(SLOT_CYCLE);

    const last = history.slice(-DAY);
    expect(
      last.every((turn) => turn.Chain!.open === 3),
      "closed stores that were making money"
    ).toBe(true);
    expect(
      sum(last, "Chain", "profit") / 3,
      "its stores earn far less than the same stores under a player"
    ).toBeGreaterThan(0.8 * sum(last, "Shop 0", "profit"));
  });

  it("ends up with its stores open when it starts with them open", async () => {
    const chain: LoopCompany = {
      name: "Chain",
      run: "npp",
      sites: [{ lane: "retail" }, { lane: "retail" }, { lane: "retail" }],
    };
    const history = await runNppEconomyLoop(thinSalesRetail([chain], 150));
    const last = history.slice(-DAY);
    expect(
      Math.min(...openCounts(last, "Chain")),
      "shut stores that were making money and never brought them back"
    ).toBe(3);
  });

  it("closes trial stores that lose money and leaves them closed for a week", async () => {
    const history = await runNppEconomyLoop(
      thinSalesRetail([closedChain({ costScale: 60 })], 2 * TRIAL_REOPEN_COOLDOWN_TURNS)
    );
    const spells = openSpells(history, "Chain");
    expect(spells.length, "never tried a store").toBeGreaterThan(0);
    expect(Math.max(...spells), "kept a losing store open after its trial").toBeLessThanOrEqual(
      TRIAL_REOPEN_TURNS + SLOT_CYCLE
    );
    const openStoreTurns = openCounts(history, "Chain").reduce((a, b) => a + b, 0);
    // Three stores, each tried at most twice in two weeks.
    expect(openStoreTurns, "kept paying for trials that fail").toBeLessThanOrEqual(
      3 * 2 * (TRIAL_REOPEN_TURNS + SLOT_CYCLE)
    );
  });

  it("does not flood the market when many companies are waiting", async () => {
    const chains = many(10, (n) => closedChain({ name: `Chain ${n}` }));
    const history = await runNppEconomyLoop(thinSalesRetail(chains, 3 * DAY));
    const openStores = (turn: LoopTurn) =>
      chains.reduce((total, chain) => total + turn[chain.name]!.open, 0);
    expect(openStores(history[DAY - 1]!), "opened a wave of trial stores at once").toBe(1);
    expect(openStores(history.at(-1)!), "stopped opening stores that would pay").toBeGreaterThan(1);
  });

  it("stays closed when it has no cash to run a store", async () => {
    const history = await runNppEconomyLoop(thinSalesRetail([closedChain({ cash: 0 })], DAY));
    expect(Math.max(...openCounts(history, "Chain"))).toBe(0);
  });

  it.each(["autopilot", "caretaker"] as const)(
    "never reopens a player's closed site on %s",
    async (run) => {
      const history = await runNppEconomyLoop(thinSalesRetail([closedChain({ run })], 2 * DAY));
      expect(Math.max(...openCounts(history, "Chain"))).toBe(0);
    }
  );

  it("keeps a paying trial store that sits outside its main business", async () => {
    const mixed: LoopCompany = {
      name: "Mixed",
      run: "npp",
      sites: [{ lane: "agriculture" }, { lane: "retail", closed: true }],
    };
    const history = await runNppEconomyLoop(thinSalesRetail([mixed], 4 * DAY));
    const last = history.at(-1)!.Mixed!;
    expect(last.sites, "sold or deleted a store that was making money").toBe(2);
    expect(last.open, "closed a site that was making money").toBe(2);
  });

  it("acts the same when the pass loads its own sites as on the live path", async () => {
    const options = thinSalesRetail([closedChain()], 2 * DAY);
    const [live, own] = await Promise.all([
      runNppEconomyLoop(options),
      runNppEconomyLoop({ ...options, load: "database" }),
    ]);
    const chain = (history: LoopTurn[]) => history.map((turn) => turn.Chain!.openIds);
    expect(chain(live)).toEqual(chain(own));
  });
});

describe("companies under an economy that changes", () => {
  const farmers = ["Agri 0", "Agri 1", "Agri 2"];

  const expectHealthy = (history: LoopTurn[], after: string) => {
    const last = history.slice(-DAY);
    for (const name of farmers) {
      expect(last.at(-1)![name]!.open, `${name} still has closed farms ${after}`).toBe(
        last.at(-1)![name]!.sites
      );
      expect(sum(last, name, "profit"), `${name} loses money ${after}`).toBeGreaterThan(0);
    }
  };

  it("stays open and profitable when nothing changes", async () => {
    const history = await runNppEconomyLoop({
      turns: 5 * DAY,
      demandInFarms: () => 7,
      companies: [...playerFarms(3), ...nppFarms(3)],
    });
    for (const name of farmers) {
      expect(
        Math.min(...openCounts(history, name)),
        `${name} closed a farm in a steady market`
      ).toBe(2);
    }
    expectHealthy(history, "in a steady market");
  });

  it("cuts back in a slump and comes back when buyers do", async () => {
    const history = await runNppEconomyLoop({
      turns: 5 * DAY,
      demandInFarms: (step) => (step < 20 ? 7 : step < 60 ? 2 : 7),
      companies: [...playerFarms(3), ...nppFarms(3)],
    });
    const slump = history.slice(20, 60);
    const fewest = Math.min(
      ...slump.map((turn) => farmers.reduce((total, name) => total + turn[name]!.open, 0))
    );
    expect(fewest, "kept every farm running with no buyers").toBeLessThan(6);
    expectHealthy(history, "after the slump ended");
  });

  it("comes back after a spell of high costs", async () => {
    const history = await runNppEconomyLoop({
      turns: 5 * DAY,
      demandInFarms: () => 7,
      costLevel: (step) => (step >= 20 && step < 50 ? 2.2 : 1),
      companies: [...playerFarms(3), ...nppFarms(3)],
    });
    expectHealthy(history, "after costs came back down");
  });

  it("spends idle cash on growth when everything sells", async () => {
    const history = await runNppEconomyLoop({
      turns: 3 * DAY,
      demandInFarms: () => 20,
      companies: [...playerFarms(3), ...nppFarms(3)],
    });
    for (const name of farmers) {
      const [first, last] = [history[0]![name]!, history.at(-1)![name]!];
      expect(last.capacity, `${name} sat on cash in a sold-out market`).toBeGreaterThan(
        1.5 * first.capacity
      );
    }
  });
});
