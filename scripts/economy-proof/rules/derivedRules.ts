/** Figures worked out from finished readings, so adding one never needs a new run. Pure. */
import { mean } from "@/lib/econometrics/rules/statistics";
import type { TurnReading } from "./types";

/** Buyers got less than this share of what they ordered. */
const SHORT_BELOW = 0.9;
const FILL = "share.fill:";

export function withDerived(reading: TurnReading): TurnReading {
  const fills = Object.entries(reading.metrics)
    .filter(([name, value]) => name.startsWith(FILL) && Number.isFinite(value))
    .map(([, value]) => value);
  if (fills.length === 0) return reading;
  return {
    ...reading,
    metrics: {
      ...reading.metrics,
      /** Share of goods in shortage. */
      "share.goodsShort": fills.filter((fill) => fill < SHORT_BELOW).length / fills.length,
      /** Orders delivered, every good counting the same whatever its size. */
      "share.averageFill": mean(fills),
    },
  };
}
