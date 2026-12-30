import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deferAfterTurn,
  deferredTurnWorkMark,
  drainDeferredTurnWork,
  drainDeferredTurnWorkThrough,
  drainDeferredTurnWorkWithin,
  pendingDeferredTurnWork,
} from "./deferredTurnWork";

afterEach(async () => {
  await drainDeferredTurnWork();
  vi.restoreAllMocks();
});

describe("deferred turn work", () => {
  it("runs queued jobs in order, only when drained", async () => {
    const order: string[] = [];
    deferAfterTurn("a", async () => void order.push("a"));
    deferAfterTurn("b", async () => void order.push("b"));
    expect(order).toEqual([]);
    expect(pendingDeferredTurnWork()).toBe(2);
    await drainDeferredTurnWork();
    expect(order).toEqual(["a", "b"]);
    expect(pendingDeferredTurnWork()).toBe(0);
  });

  it("keeps draining after a job fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ran: string[] = [];
    deferAfterTurn("fails", async () => {
      throw new Error("boom");
    });
    deferAfterTurn("after", async () => void ran.push("after"));
    await drainDeferredTurnWork();
    expect(ran).toEqual(["after"]);
  });

  it("shares one drain between concurrent callers, including work queued meanwhile", async () => {
    const ran: string[] = [];
    let release!: () => void;
    deferAfterTurn("slow", () => new Promise<void>((resolve) => (release = resolve)));
    const first = drainDeferredTurnWork();
    deferAfterTurn("late", async () => void ran.push("late"));
    const second = drainDeferredTurnWork();
    expect(second).toBe(first);
    release();
    await second;
    expect(ran).toEqual(["late"]);
  });

  it("drains only the previous turn's work when given a mark", async () => {
    const ran: string[] = [];
    deferAfterTurn("previous", async () => void ran.push("previous"));
    const mark = deferredTurnWorkMark();
    deferAfterTurn("this turn", async () => void ran.push("this turn"));
    await drainDeferredTurnWorkThrough(mark);
    expect(ran).toEqual(["previous"]);
    expect(pendingDeferredTurnWork()).toBe(1);
    await drainDeferredTurnWork();
    expect(ran).toEqual(["previous", "this turn"]);
  });

  it("extends a bounded drain when a full drain joins it", async () => {
    const ran: string[] = [];
    let release!: () => void;
    deferAfterTurn("slow", () => new Promise<void>((resolve) => (release = resolve)));
    const bounded = drainDeferredTurnWorkThrough(deferredTurnWorkMark());
    deferAfterTurn("late", async () => void ran.push("late"));
    const full = drainDeferredTurnWork();
    release();
    await Promise.all([bounded, full]);
    expect(ran).toEqual(["late"]);
  });

  it("does not carry an old limit into the next drain", async () => {
    const ran: string[] = [];
    await drainDeferredTurnWork();
    const mark = deferredTurnWorkMark();
    deferAfterTurn("queued later", async () => void ran.push("queued later"));
    await drainDeferredTurnWorkThrough(mark);
    expect(ran).toEqual([]);
  });

  it("gives up waiting at the shutdown deadline without dropping the job", async () => {
    let release!: () => void;
    deferAfterTurn("slow", () => new Promise<void>((resolve) => (release = resolve)));
    expect(await drainDeferredTurnWorkWithin(5)).toBe(false);
    release();
    expect(await drainDeferredTurnWorkWithin(1_000)).toBe(true);
  });
});
