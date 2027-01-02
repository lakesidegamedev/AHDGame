"use client";

import { useState } from "react";
import { Segmented } from "@/components/corporation/dense/DenseKit";
import { GOUGE_JUMP } from "@/lib/market/brandLoyalty";
import {
  AUTOMATIC_PRICING,
  FLOOR_CHOICES,
  INPUT_BUYING_STEPS,
  isAutomaticPricing,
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
  /** False for a by-product: its site buys inputs for its main good. */
  showInputs?: boolean;
  disabled?: boolean;
}

const deepestCut = `${Math.round((1 - MARKDOWN_MIN_FACTOR) * 100)}%`;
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
  showInputs = true,
  disabled = false,
}: PricingSlidersProps) {
  const [opened, setOpened] = useState(false);
  const automatic = !opened && isAutomaticPricing(value, showInputs);
  const choose = (mode: "automatic" | "custom") => {
    setOpened(mode === "custom");
    if (mode === "custom") return;
    const { inputs, ...prices } = AUTOMATIC_PRICING;
    onChange(showInputs ? { ...prices, inputs } : prices);
  };
  const modeRow = (
    <div className="border-b border-card-border/60 py-2 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-body-sm font-medium text-foreground">How prices are set</span>
        <Segmented
          ariaLabel="How prices are set"
          value={automatic ? "automatic" : "custom"}
          options={[
            { value: "automatic", label: "Automatic" },
            { value: "custom", label: "Custom" },
          ]}
          disabled={disabled}
          onChange={choose}
        />
      </div>
      {automatic && (
        <p className="mt-1 text-body-sm text-muted">
          Follows the market. Asks more when you sell out and less when goods are left over.
        </p>
      )}
    </div>
  );
  if (automatic) return modeRow;

  const marks: DecisionMark[] = [];
  if (good?.usualPricePct != null)
    marks.push({ at: good.usualPricePct + GOUGE_JUMP * 100, label: "Loyalty drops" });
  if (good?.unitCost != null && good.marketUnitPrice > 0)
    marks.push({
      at: (good.unitCost / good.marketUnitPrice - 1) * 100,
      label: "Sells at a loss",
    });
  const tolerance = TOLERANCE_STEPS.findIndex((step) => step.id === value.tolerance);
  const inputs = INPUT_BUYING_STEPS.findIndex((step) => step.id === value.inputs);
  const floors = FLOOR_CHOICES.includes(value.floor)
    ? FLOOR_CHOICES
    : [...FLOOR_CHOICES, value.floor].sort((a, b) => (a ?? -1) - (b ?? -1));

  return (
    <>
      {modeRow}
      <DecisionSlider
        name="Target"
        about="What you charge against the market price. At the market price your site asks a little more when it sells out and a little less when it does not."
        left={{
          label: "Profit",
          short: "double the price",
          means: "Double the market price. Few buyers.",
        }}
        right={{
          label: "Market share",
          short: "half the price",
          means: "Half the market price. Sells first.",
        }}
        stops={MARKET_TARGET_STOPS}
        value={value.target}
        saved={saved.target}
        neutral={0}
        format={targetLabel}
        marks={marks}
        disabled={disabled}
        onChange={(target) => onChange({ target })}
      />
      <DecisionSlider
        name="Tolerance for unsold stock"
        about="How many turns of unsold sales you hold before you cut the price."
        left={{
          label: "Hold firm on price",
          short: "never cut",
          means: "Keeps the price, however much is left over.",
        }}
        right={{
          label: "Sell goods",
          short: `cut up to ${deepestCut}`,
          means: `Cuts the price by up to ${deepestCut} as soon as some is left over.`,
        }}
        stops={TOLERANCE_STOPS}
        stepped
        value={tolerance}
        saved={TOLERANCE_STEPS.findIndex((step) => step.id === saved.tolerance)}
        format={(step) => TOLERANCE_STEPS[step]?.label ?? ""}
        disabled={disabled}
        onChange={(step) => onChange({ tolerance: TOLERANCE_STEPS[step].id })}
      />
      {showInputs && (
        <DecisionSlider
          name="Tolerance for input costs"
          about="How much you will pay for inputs. Normal pays a bit over the market price when goods are short."
          left={{
            label: "Protect margins",
            short: "run less",
            means: `Skips inputs that take over ${Math.round(INPUT_BUYING_SALES_SHARE.strict * 100)}% of the sale price. Plants may slow down.`,
          }}
          right={{
            label: "Keep plants running",
            short: "even at a loss",
            means: `Pays up to ${INPUT_BUYING_PRICE_MULTIPLE.any} times the market price, even at a loss.`,
          }}
          stops={INPUT_STOPS}
          stepped
          value={inputs}
          saved={INPUT_BUYING_STEPS.findIndex((step) => step.id === saved.inputs)}
          format={(step) => INPUT_BUYING_STEPS[step]?.label ?? ""}
          disabled={disabled}
          onChange={(step) => onChange({ inputs: INPUT_BUYING_STEPS[step].id })}
        />
      )}
      <label className="flex flex-wrap items-center justify-between gap-2 py-2 font-medium text-body-sm text-foreground">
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
    </>
  );
}
