import { describe, expect, it } from "vitest";
import { freightLoadStatus } from "@/lib/logistics/freightVisibility";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import {
  buildFundedFreightState,
  buildSourcingFreightState,
  isFundedFreightState,
  isSourcingFreightState,
  summarizeFundedFreightState,
} from "./stateFreightView";

const daily = (perTurn: number) => perTurn * TURNS_PER_DAY;

describe("stateFreightView rules", () => {
  it("converts sourcing freight load and capacity from daily to per turn", () => {
    const state = buildSourcingFreightState({
      observedBulk: daily(4_500),
      observedSpecial: daily(2_262),
      stateSupplyDaily: daily(4_508),
      turn: 534,
    });

    expect(state).toEqual({
      mode: "sourcing",
      observedLoad: 6_762,
      capacity: 4_508,
      turn: 534,
    });
    expect(isSourcingFreightState(state)).toBe(true);
    expect(isFundedFreightState(state)).toBe(false);
  });

  it("keeps sourcing thresholds accurate when per-turn values would round to 150%", () => {
    const state = buildSourcingFreightState({
      observedBulk: 36.05,
      stateSupplyDaily: 24.04,
      turn: 1,
    });
    expect(freightLoadStatus(state.observedLoad, state.capacity).status).toBe("congested");
  });

  it.each([
    [0, "quiet"],
    [10, "covered"],
  ] as const)(
    "labels %i units on both sides without claiming a local surplus",
    (volume, status) => {
      const summary = summarizeFundedFreightState({
        mode: "funded",
        turn: 1,
        stateSupply: volume,
        stateDemand: volume,
        countryId: "US",
        countrySupply: 100,
        countryDemand: 150,
      });
      expect(summary.status).toBe(status);
    }
  );

  it("converts funded state and country freight figures to per turn on the commodity page basis", () => {
    const state = buildFundedFreightState({
      stateSupplyDaily: 108_190.78,
      stateDemandDaily: 33_184.59,
      countryId: "US",
      countrySupplyDaily: 1_143_741,
      countryDemandDaily: 1_197_371,
      turn: 534,
    });

    expect(state).toEqual({
      mode: "funded",
      turn: 534,
      stateSupply: 4_507.95,
      stateDemand: 1_382.69,
      countryId: "US",
      countrySupply: 47_655.88,
      countryDemand: 49_890.46,
    });
    expect(isFundedFreightState(state)).toBe(true);
    expect(isSourcingFreightState(state)).toBe(false);

    const summary = summarizeFundedFreightState(state);
    expect(summary.status).toBe("national_short");
    expect(summary.stateSupply).toBe(4_508);
    expect(summary.stateDemand).toBe(1_383);
    expect(summary.stateBalance).toBe(summary.stateSupply - summary.stateDemand);
    expect(summary.countrySupply).toBe(47_656);
    expect(summary.countryDemand).toBe(49_890);
    expect(summary.countryBalance).toBe(summary.countrySupply - summary.countryDemand);
  });

  it("reconciles displayed balance with rounded supply and demand even across half-unit boundaries", () => {
    const summary = summarizeFundedFreightState({
      mode: "funded",
      turn: 10,
      stateSupply: 10.4,
      stateDemand: 5.6,
      countryId: "US",
      countrySupply: 20.4,
      countryDemand: 25.6,
    });

    expect(summary.stateSupply).toBe(10);
    expect(summary.stateDemand).toBe(6);
    expect(summary.stateBalance).toBe(4);
    expect(summary.countrySupply).toBe(20);
    expect(summary.countryDemand).toBe(26);
    expect(summary.countryBalance).toBe(-6);
  });

  it("marks a state with more demand than supply as state_short", () => {
    const summary = summarizeFundedFreightState({
      mode: "funded",
      turn: 534,
      stateSupply: 165,
      stateDemand: 4_900,
      countryId: "US",
      countrySupply: 48_600,
      countryDemand: 45_300,
    });

    expect(summary.status).toBe("state_short");
    expect(summary.stateBalance).toBe(-4_735);
    expect(summary.countryBalance).toBe(3_300);
  });

  it("uses enough display precision to explain a small real shortage", () => {
    const summary = summarizeFundedFreightState({
      mode: "funded",
      turn: 1,
      stateSupply: 100.1,
      stateDemand: 100.4,
      countryId: "US",
      countrySupply: 200.01,
      countryDemand: 200.02,
    });
    expect(summary).toMatchObject({
      status: "state_short",
      stateSupply: 100.1,
      stateDemand: 100.4,
      stateBalance: -0.3,
      countryBalance: -0.01,
    });
  });

  it("marks covered when both state and country supply meet demand", () => {
    const summary = summarizeFundedFreightState({
      mode: "funded",
      turn: 534,
      stateSupply: 4_508,
      stateDemand: 1_383,
      countryId: "US",
      countrySupply: 48_600,
      countryDemand: 45_300,
    });

    expect(summary.status).toBe("covered");
  });
});
