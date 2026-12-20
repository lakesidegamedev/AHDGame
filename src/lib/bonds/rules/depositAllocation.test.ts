import { describe, expect, it } from "vitest";
import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";
import {
  BOND_POOL_DEPOSIT_NET_M2_CAP_SHARE,
  BOND_POOL_DEPOSIT_SHORTFALL_RATE,
  BOND_POOL_DEPOSIT_TARGET_M2_SHARE,
  BOND_POOL_EXTERNAL_DEPOSIT_FLOOR_SHARE,
  BOND_POOL_EXTERNAL_DEPOSIT_MAX_TURN_SHARE,
  netBondPoolDepositAllocation,
  planBondPoolDepositAllocation,
  planBondPoolDepositReturn,
  resolveBondPoolLiquidityTarget,
} from "./depositAllocation";

describe("bond pool conserved deposit allocation rules", () => {
  it("keeps calibrated target unchanged when deposit allocation is disabled", () => {
    expect(
      resolveBondPoolLiquidityTarget({
        calibratedTargetLocal: 1_312_000_000_000,
        latestM2Local: 26_000_000_000_000,
        depositAllocationEnabled: false,
      })
    ).toBe(1_312_000_000_000);
  });

  it("lifts target floor to 10% of M2 when enabled and scales with M2 growth", () => {
    const initial = resolveBondPoolLiquidityTarget({
      calibratedTargetLocal: 1_312_000_000_000,
      latestM2Local: 26_000_000_000_000,
      depositAllocationEnabled: true,
    });
    expect(initial).toBe(26_000_000_000_000 * BOND_POOL_DEPOSIT_TARGET_M2_SHARE);

    const grown = resolveBondPoolLiquidityTarget({
      calibratedTargetLocal: initial,
      latestM2Local: 100_000_000_000_000,
      depositAllocationEnabled: true,
    });
    expect(grown).toBe(100_000_000_000_000 * BOND_POOL_DEPOSIT_TARGET_M2_SHARE);

    // Preserves a calibrated target that already sits above 10% of M2.
    expect(
      resolveBondPoolLiquidityTarget({
        calibratedTargetLocal: 15_000_000_000_000,
        latestM2Local: 100_000_000_000_000,
        depositAllocationEnabled: true,
      })
    ).toBe(15_000_000_000_000);
  });

  it("tracks net cumulative deposit allocation and floors at zero", () => {
    expect(
      netBondPoolDepositAllocation({
        openingAllocationIn: 500,
        depositAllocationIn: 300,
        depositReturnOut: 200,
      })
    ).toBe(600);
    expect(
      netBondPoolDepositAllocation({
        openingAllocationIn: 100,
        depositAllocationIn: 50,
        depositReturnOut: 500,
      })
    ).toBe(0);
    expect(netBondPoolDepositAllocation(undefined)).toBe(0);
  });

  it("allocates 2% of liquidity shortfall when pace and headroom allow", () => {
    const m2 = 10_000_000;
    const target = m2 * BOND_POOL_DEPOSIT_TARGET_M2_SHARE; // 1,000,000
    const plan = planBondPoolDepositAllocation({
      cashLocal: 200_000,
      liquidityTargetLocal: target,
      m2Local: m2,
      netDepositAllocationLocal: 500_000,
      sources: [{ id: "US", balanceLocal: 8_000_000 }],
    });
    // Shortfall is 800,000 -> 2% = 16,000 (< 0.5% of 8M = 40,000).
    expect(plan.totalLocal).toBe(800_000 * BOND_POOL_DEPOSIT_SHORTFALL_RATE);
    expect(plan.bankMoves).toEqual([{ bankId: "US", amountLocal: 16_000 }]);
  });

  it("caps single-turn allocation at 0.5% of external broad money", () => {
    const plan = planBondPoolDepositAllocation({
      cashLocal: 0,
      liquidityTargetLocal: 1_000_000,
      m2Local: 10_000_000,
      netDepositAllocationLocal: 0,
      sources: [{ id: "US", balanceLocal: 2_000_000 }],
    });
    // 2% of 1M shortfall = 20,000, capped by 0.5% of 2M deposits = 10,000.
    expect(plan.totalLocal).toBe(2_000_000 * BOND_POOL_EXTERNAL_DEPOSIT_MAX_TURN_SHARE);
    expect(plan.bankMoves).toEqual([{ bankId: "US", amountLocal: 10_000 }]);
  });

  it("enforces the 25% of M2 cumulative net deposit allocation cap", () => {
    const m2 = 10_000_000;
    const cap = m2 * BOND_POOL_DEPOSIT_NET_M2_CAP_SHARE; // 2,500,000
    const plan = planBondPoolDepositAllocation({
      cashLocal: 0,
      liquidityTargetLocal: 1_000_000,
      m2Local: m2,
      netDepositAllocationLocal: cap - 3_500,
      sources: [{ id: "US", balanceLocal: 8_000_000 }],
    });
    expect(plan.totalLocal).toBe(3_500);

    const exhausted = planBondPoolDepositAllocation({
      cashLocal: 0,
      liquidityTargetLocal: 1_000_000,
      m2Local: m2,
      netDepositAllocationLocal: cap,
      sources: [{ id: "US", balanceLocal: 8_000_000 }],
    });
    expect(exhausted).toEqual({ totalLocal: 0, bankMoves: [] });
  });

  it("holds the 50% combined external-deposit floor invariant across repeated drains", () => {
    let external = 1_000_000;
    let netAllocated = 0;
    const combinedOpening = external + netAllocated;
    const m2 = 10_000_000; // high M2 so the 25% M2 cap does not bind before the 50% floor
    for (let turn = 0; turn < 500; turn++) {
      // Simulate every transferred dollar immediately leaving the pool via corporate issuance.
      const plan = planBondPoolDepositAllocation({
        cashLocal: 0,
        liquidityTargetLocal: 1_000_000,
        m2Local: m2,
        netDepositAllocationLocal: netAllocated,
        sources: [{ id: "US", balanceLocal: external }],
      });
      if (plan.totalLocal === 0) break;
      external -= plan.totalLocal;
      netAllocated += plan.totalLocal;
      expect(external).toBeGreaterThanOrEqual(
        combinedOpening * BOND_POOL_EXTERNAL_DEPOSIT_FLOOR_SHARE - 0.01
      );
    }
    expect(external).toBeCloseTo(combinedOpening * BOND_POOL_EXTERNAL_DEPOSIT_FLOOR_SHARE, 2);
    expect(netAllocated).toBeCloseTo(combinedOpening * BOND_POOL_EXTERNAL_DEPOSIT_FLOOR_SHARE, 2);
  });

  it("splits allocations pro-rata across multi-bank shared currencies deterministically", () => {
    const plan = planBondPoolDepositAllocation({
      cashLocal: 0,
      liquidityTargetLocal: 1_000_000,
      m2Local: 10_000_000,
      netDepositAllocationLocal: 0,
      sources: [
        { id: "FR", balanceLocal: 3_000_000 },
        { id: "DE", balanceLocal: 6_000_000 },
        { id: "IE", balanceLocal: 1_000_000 },
      ],
    });
    // 2% of 1M = 20,000 (< 0.5% of 10M = 50,000), split 60% DE / 30% FR / 10% IE.
    expect(plan.totalLocal).toBe(20_000);
    expect(plan.bankMoves).toEqual([
      { bankId: "DE", amountLocal: 12_000 },
      { bankId: "FR", amountLocal: 6_000 },
      { bankId: "IE", amountLocal: 2_000 },
    ]);
  });

  it("stays float64-representable on large-denomination currencies", () => {
    const external = 1.5e15;
    const cash = 1e14;
    const plan = planBondPoolDepositAllocation({
      cashLocal: cash,
      liquidityTargetLocal: 2e14,
      m2Local: 2e15,
      netDepositAllocationLocal: 5e13,
      sources: [{ id: "IT", balanceLocal: external }],
    });
    expect(plan.totalLocal).toBeGreaterThan(0);
    expect(cashDeltaIsRepresented(external, -plan.totalLocal)).toBe(true);
    expect(cashDeltaIsRepresented(cash, plan.totalLocal)).toBe(true);
  });

  it("returns excess sweeps to external deposits up to net allocation and sends residual to sweepOut", () => {
    const plan = planBondPoolDepositReturn({
      sweepLocal: 500_000,
      netDepositAllocationLocal: 300_000,
      targets: [
        { id: "DE", balanceLocal: 2_000_000 },
        { id: "FR", balanceLocal: 1_000_000 },
      ],
    });
    expect(plan.depositReturnLocal).toBe(300_000);
    expect(plan.residualSweepLocal).toBe(200_000);
    expect(plan.bankMoves).toEqual([
      { bankId: "DE", amountLocal: 200_000 },
      { bankId: "FR", amountLocal: 100_000 },
    ]);
  });

  it("routes the full sweep to residual sweepOut when there is no net deposit allocation", () => {
    const plan = planBondPoolDepositReturn({
      sweepLocal: 450,
      netDepositAllocationLocal: 0,
      targets: [{ id: "US", balanceLocal: 10_000 }],
    });
    expect(plan).toEqual({ depositReturnLocal: 0, residualSweepLocal: 450, bankMoves: [] });
  });
});
