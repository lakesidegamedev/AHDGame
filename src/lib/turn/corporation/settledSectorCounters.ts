import type { CorporateSector } from "@/lib/db/types/corporation";
import {
  offtakeUnits,
  type CaptiveProduct,
} from "@/lib/market/producerMarket/captiveDeliveryRules";

export type StreakStep = "increment" | "reset" | "hold";

export function absoluteStreak(value: number | undefined, step: StreakStep): number {
  const openingValue = value ?? 0;
  if (!Number.isSafeInteger(openingValue)) throw new Error("Invalid sector sale streak");
  return step === "reset" ? 0 : step === "increment" ? openingValue + 1 : openingValue;
}

export function settledSectorCounterUpdate(
  set: Partial<CorporateSector> & { "producerSettlement.zeroSalesCounted"?: true },
  zeroSales: StreakStep,
  lowSale: StreakStep
): { $set: Record<string, unknown>; $inc?: Record<string, number> } {
  const $set: Record<string, unknown> = { ...set };
  const $inc: Record<string, number> = {};
  let hasInc = false;
  if (zeroSales === "reset") $set.producerZeroSalesTurns = 0;
  else if (zeroSales === "increment") {
    $inc.producerZeroSalesTurns = 1;
    hasInc = true;
  }
  if (lowSale === "reset") $set.fundedLowSaleTurns = 0;
  else if (lowSale === "increment") {
    $inc.fundedLowSaleTurns = 1;
    hasInc = true;
  }
  return hasInc ? { $set, $inc } : { $set };
}

/** Whether a settled producer result resets, extends, or holds the zero-sales streak. */
export function settledZeroSalesStep(
  producer: {
    soldUnits: number;
    producedUnits: number;
    products?: readonly CaptiveProduct[];
  },
  captive: boolean
): StreakStep {
  const sold = captive ? offtakeUnits(producer) : producer.soldUnits;
  return sold > 0 ? "reset" : producer.producedUnits > 0 ? "increment" : "hold";
}

/** A replayed settlement may reset a streak but never extends it twice. */
export function noRepeatIncrement(step: StreakStep, alreadyPublished: boolean): StreakStep {
  return alreadyPublished && step === "increment" ? "hold" : step;
}
