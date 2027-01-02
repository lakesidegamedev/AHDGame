"use client";

import {
  OUTPUT_STOPS,
  PLANTS_RUNNING_STOPS,
  WAGE_STOPS,
} from "@/lib/corporations/rules/controlPanel";
import { getInputMultiplier, getOutputMultiplier } from "@/lib/utils/productionPolicy";
import { DecisionSlider } from "./DecisionSlider";

interface SiteSliderProps {
  value: number;
  saved: number;
  onChange: (value: number) => void;
  note?: string;
  disabled?: boolean;
}

const change = (multiplier: number) => `${Math.round(Math.abs(multiplier - 1) * 100)}%`;

export function outputLabel(value: number): string {
  return value === 0 ? "Normal" : `${value > 0 ? "+" : ""}${value}%`;
}

/** Pay against the industry baseline, in percent. */
export function wageLabel(value: number): string {
  if (value === 100) return "Industry pay";
  return `${Math.abs(value - 100)}% ${value > 100 ? "above" : "below"} industry`;
}

/** How hard the plants run, the same for one site, one good or the whole company. */
export function OutputSlider(props: SiteSliderProps) {
  return (
    <DecisionSlider
      name="Output"
      about="How hard your plants work. It moves a few points a turn."
      left={{
        label: "Save inputs",
        means: `${change(getOutputMultiplier(-25))} less output, ${change(getInputMultiplier(-25))} fewer inputs.`,
      }}
      right={{
        label: "Make more",
        means: `${change(getOutputMultiplier(25))} more output, ${change(getInputMultiplier(25))} more inputs.`,
      }}
      stops={OUTPUT_STOPS}
      neutral={0}
      format={outputLabel}
      {...props}
    />
  );
}

/** Share of the plants that work. One site may pass finer stops than the company's quarters. */
export function PlantsRunningSlider({
  stops = PLANTS_RUNNING_STOPS,
  ...props
}: SiteSliderProps & { stops?: readonly number[] }) {
  return (
    <DecisionSlider
      name="Plants running"
      about="How many of your plants work. You keep the rest and can restart them for free."
      left={{ label: "Pause", means: "Every plant stops. You still pay a little upkeep." }}
      right={{ label: "Run everything", means: "Every plant works, every turn." }}
      stops={stops}
      stepped={stops === PLANTS_RUNNING_STOPS}
      format={(value) => (value === 0 ? "All paused" : value === 100 ? "All" : `${value}%`)}
      {...props}
    />
  );
}

export function WageSlider(props: SiteSliderProps) {
  return (
    <DecisionSlider
      name="Wages"
      about="What you pay against the usual pay in each industry."
      left={{
        label: "Save on pay",
        means: `${100 - WAGE_STOPS[0]}% below industry pay. Harder to fill jobs.`,
      }}
      right={{
        label: "Attract workers",
        means: `${WAGE_STOPS[WAGE_STOPS.length - 1] / 100} times industry pay.`,
      }}
      stops={WAGE_STOPS}
      neutral={100}
      format={wageLabel}
      {...props}
    />
  );
}
