import { describe, expect, it } from "vitest";
import type { StatePartyOrg, StateRegistrationPool } from "@/lib/db/types";
import { registrationPresenceKey } from "@/lib/parties/rules/registrationPresence";
import { planStateRegDriftDecay } from "./regDriftDecay";

const now = new Date("2026-01-01T00:00:00Z");
const party = (id: string, org: number, reg: number): StatePartyOrg =>
  ({
    _id: id,
    partyId: id,
    countryId: "US",
    stateId: "CA",
    organization: org,
    registration: reg,
  }) as StatePartyOrg;
const pool = (independent: number, unregistered: number): StateRegistrationPool =>
  ({
    _id: "US_CA",
    countryId: "US",
    stateId: "CA",
    independent,
    unregistered,
  }) as StateRegistrationPool;
const presence = new Set([registrationPresenceKey("US", "small", "CA")]);
function plan(parties: StatePartyOrg[], p: StateRegistrationPool, live = presence) {
  return planStateRegDriftDecay({
    countryId: "US",
    stateId: "CA",
    parties,
    pool: p,
    turn: 100,
    now,
    catchUpPresence: live,
  })!;
}
function registration(result: ReturnType<typeof plan>, id: string, fallback: number) {
  return result.partyUpdates.find((row) => row.rowId === id)?.newReg ?? fallback;
}
function total(result: ReturnType<typeof plan>, parties: StatePartyOrg[]) {
  return (
    parties.reduce((sum, p) => sum + registration(result, p._id, p.registration ?? 0), 0) +
    result.poolUpdate.newIndependent +
    result.poolUpdate.newUnregistered
  );
}
describe("regional registration catch-up", () => {
  it.each([
    [0, 0.01],
    [2.5, 0.005],
    [4.9, 0.0002],
  ])("tapers the extra drift at %s%%", (reg, expected) => {
    const parties = [party("small", 10, reg), party("other", 60, 50)];
    const p = pool(30, 20 - reg);
    const baseline = plan(parties, p, new Set());
    const boosted = plan(parties, p);
    // Compare the drift ledger before the existing decay, which also redistributes registration.
    const gain = (result: ReturnType<typeof plan>) =>
      result.ledgerRows
        .filter((r) => r.partyId === "small" && r.source === "drift")
        .reduce((sum, r) => sum + r.delta, 0);
    expect(gain(boosted) - gain(baseline)).toBeCloseTo(expected, 8);
    expect(total(boosted, parties)).toBeCloseTo(100, 8);
  });
  it("requires live local presence and positive organization", () => {
    const parties = [party("small", 10, 0), party("other", 40, 40)];
    const p = pool(30, 30);
    expect(plan(parties, p, new Set())).toEqual(
      plan(parties, p, new Set([registrationPresenceKey("US", "small", "NY")]))
    );
    const empty = [party("small", 0, 0), party("other", 40, 40)];
    expect(plan(empty, p)).toEqual(plan(empty, p, new Set()));
  });
  it("does not exceed the local organization target or cross the band", () => {
    const lowOrg = [party("small", 0.08, 0), party("other", 50, 50)];
    const r = plan(lowOrg, pool(25, 25));
    const drift = r.ledgerRows.find((row) => row.partyId === "small" && row.source === "drift")!;
    expect(drift.value).toBeCloseTo(0.08, 8);
    const edge = [party("small", 10, 4.999), party("other", 50, 50)];
    const e = plan(edge, pool(20, 25.001));
    const base = plan(edge, pool(20, 25.001), new Set());
    expect(
      e.ledgerRows.find((row) => row.partyId === "small" && row.source === "drift")!.value
    ).toBeCloseTo(
      base.ledgerRows.find((row) => row.partyId === "small" && row.source === "drift")!.value,
      8
    );
  });
  it("does not mint registration when the pool and party surplus are exhausted", () => {
    const parties = [party("small", 10, 0), party("other", 100, 100)];
    const p = pool(0, 0);
    const boosted = plan(parties, p);
    expect(total(boosted, parties)).toBeCloseTo(100, 8);
    expect(
      boosted.ledgerRows.some(
        (row) => row.partyId === "small" && row.source === "drift" && row.delta > 0
      )
    ).toBe(false);
  });
  it("leaves parties at and above 5% on their existing trajectory", () => {
    for (const reg of [5, 10]) {
      const parties = [party("small", 20, reg), party("other", 50, 50)];
      const p = pool(25, 25 - reg);
      expect(plan(parties, p)).toEqual(plan(parties, p, new Set()));
    }
  });
});
