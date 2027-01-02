"use client";

import { GOUGE_JUMP } from "@/lib/market/brandLoyalty";
import {
  FLOOR_CHOICES,
  INPUT_BUYING_STEPS,
  MARKET_TARGET_STOPS,
  TOLERANCE_STEPS,
  type PricingSetting,
} from "@/lib/corporations/rules/controlPanel";
import {
  INPUT_BUYING_PRICE_MULTIPLE,
  INPUT_BUYING_SALES_SHARE,
} from "@/lib/market/producerMarket/inputBuyingRules";
import { MARKDOWN_MIN_FACTOR } from "@/lib/market/producerMarket/stockCoverRules";
import { DecisionSlider, type DecisionMark } from "./DecisionSlider";

interface PricingSlidersProps {
  value: PricingSetting;
  saved: PricingSetting;
  onChange: (patch: Partial<PricingSetting>) => void;
  /** The good being priced, when it is one good: its break-even and loyalty limits go on the track. */
  good?: {
    unitCost?: number | null;
    marketUnitPrice: number;
    usualPricePct: number | null;
  } | null;
  /** Share of last turn's sales that went on inputs, 0 to 1. Null hides the line. */
  inputShare: number | null;
  /** False for a by-product: its site buys inputs for its main good. */
  showInputs?: boolean;
  disabled?: boolean;
}

const TOLERANCE_STOPS = TOLERANCE_STEPS.map((_, i) => i);
const INPUT_STOPS = INPUT_BUYING_STEPS.map((_, i) => i);

export function targetLabel(target: number): string {
  if (target === 0) return "Market price";
  return `${Math.abs(target)}% ${target > 0 ? "above" : "below"} market`;
}

function floorLabel(floor: number | null): string {
  if (floor === null) return "any price";
  return floor === 0 ? "what it costs to make" : `${floor}% over what it costs to make`;
}

/** Every price decision, the same for one site, one good or the whole company. */
export function PricingSliders({
  value,
  saved,
  onChange,
  good,
  inputShare,
  showInputs = true,
  disabled = false,
}: PricingSlidersProps) {
  const marks: DecisionMark[] = [];
  if (good?.usualPricePct != null)
    marks.push({ at: good.usualPricePct + GOUGE_JUMP * 100, label: "Above this, loyalty drops" });
  if (good?.unitCost != null && good.marketUnitPrice > 0)
    marks.push({
      at: (good.unitCost / good.marketUnitPrice - 1) * 100,
      label: "Below this, each sale loses money",
    });
  const tolerance = TOLERANCE_STEPS.findIndex((step) => step.id === value.tolerance);
  const inputs = INPUT_BUYING_STEPS.findIndex((step) => step.id === value.inputs);
  const floors = FLOOR_CHOICES.includes(value.floor)
    ? FLOOR_CHOICES
    : [...FLOOR_CHOICES, value.floor].sort((a, b) => (a ?? -1) - (b ?? -1));
  const spent = inputShare !== null ? Math.round(inputShare * 100) : null;

  return (
    <>
      <div>
        <DecisionSlider
          name="Target"
          left={{ label: "Profit", means: "Double the market price. Few buyers." }}
          right={{ label: "Market share", means: "Half the market price. Sells first." }}
          stops={MARKET_TARGET_STOPS}
          value={value.target}
          saved={saved.target}
          neutral={0}
          format={targetLabel}
          marks={marks}
          disabled={disabled}
          onChange={(target) => onChange({ target })}
        />
        <label className="mt-3 flex flex-wrap items-center gap-2 text-body-sm text-foreground">
          Never sell for less than
          <select
            value={value.floor ?? ""}
            disabled={disabled}
            onChange={(event) =>
              onChange({ floor: event.target.value === "" ? null : Number(event.target.value) })
            }
            className={`h-8 min-w-0 max-w-full rounded-md border bg-background px-2 text-body-sm font-medium text-foreground ${
              value.floor !== saved.floor ? "border-primary" : "border-card-border"
            }`}
          >
            {floors.map((floor) => (
              <option key={floor ?? "any"} value={floor ?? ""}>
                {floorLabel(floor)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <DecisionSlider
        name="Tolerance for unsold stock"
        left={{
          label: "Hold firm on price",
          means: "Never cut the price, however much is left over.",
        }}
        right={{
          label: "Sell goods",
          means: `Cut the price by up to ${Math.round((1 - MARKDOWN_MIN_FACTOR) * 100)}% as soon as some is left over.`,
        }}
        stops={TOLERANCE_STOPS}
        stepped
        value={tolerance}
        saved={TOLERANCE_STEPS.findIndex((step) => step.id === saved.tolerance)}
        format={(step) => TOLERANCE_STEPS[step]?.label ?? ""}
        note={TOLERANCE_STEPS[tolerance]?.detail}
        disabled={disabled}
        onChange={(step) => onChange({ tolerance: TOLERANCE_STEPS[step].id })}
      />
      {showInputs && (
        <DecisionSlider
          name="Tolerance for input costs"
          left={{
            label: "Protect margins",
            means: `Skip inputs that take over ${Math.round(INPUT_BUYING_SALES_SHARE.strict * 100)}% of the sale price. Plants may slow down.`,
          }}
          right={{
            label: "Keep plants running",
            means: `Pay up to ${INPUT_BUYING_PRICE_MULTIPLE.any} times the market price, even at a loss.`,
          }}
          stops={INPUT_STOPS}
          stepped
          value={inputs}
          saved={INPUT_BUYING_STEPS.findIndex((step) => step.id === saved.inputs)}
          format={(step) => INPUT_BUYING_STEPS[step]?.label ?? ""}
          note={`${INPUT_BUYING_STEPS[inputs]?.detail ?? ""}${
            spent !== null ? ` Last turn they cost ${spent}% of what these goods sold for.` : ""
          }`}
          disabled={disabled}
          onChange={(step) => onChange({ inputs: INPUT_BUYING_STEPS[step].id })}
        />
      )}
    </>
  );
}
