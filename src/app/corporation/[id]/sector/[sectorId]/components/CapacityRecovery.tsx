"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { PauseCircle, PlayCircle } from "lucide-react";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import { COLD_CAPACITY_UPKEEP_FRACTION } from "@/lib/corporations/investment/rules";
import { InfoTooltip } from "@/components/InfoTooltip";
import { Button } from "@/components/ui/Button";
import { Slider } from "@/components/ui/Slider";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { PlantsData } from "../types";
import type { PlantSizingSector } from "@/lib/constants/facilityQuantum";
import {
  CAPACITY_UNIT_LABEL,
  formatUnits,
  sectorPlantCount,
} from "@/components/corporation/plantsPresentation";

const CAPACITY_PRESETS = [25, 50, 75, 100] as const;

export default function CapacityRecovery({
  plants,
  sizing,
  busy,
  onResize,
  onMothball,
  onReactivate,
}: {
  plants: PlantsData;
  /** What decides how big one plant is: lane, operating model, strategy. */
  sizing: PlantSizingSector;
  busy: boolean;
  onResize: (activePercent: number) => void;
  onMothball?: () => void;
  onReactivate?: () => void;
}) {
  const t = useTranslations("corporations.sectorInvestment");
  const { formatAmount } = useCurrency();
  const current = plants.mothballed ? 0 : Math.round(plants.activeCapacityPercent ?? 100);
  const [percent, setPercent] = useState(current);
  const coldUpkeep = plants.capacityRecovery?.coldUpkeepDailyAnchor;
  const totalPlants = sectorPlantCount({
    ...sizing,
    plantCount: plants.plantCount,
    capacityUnits: plants.capacityUnits,
  });
  const activeCount = Math.round((totalPlants * percent) / 100);
  const coldPerTurn =
    coldUpkeep != null ? (coldUpkeep * (1 - percent / 100)) / TURNS_PER_DAY : null;

  const handleApply = () => {
    if (percent === 0) {
      if (onMothball) {
        onMothball();
      } else {
        onResize(0);
      }
      return;
    }
    if (plants.mothballed && percent === 100 && onReactivate) {
      onReactivate();
      return;
    }
    onResize(percent);
  };

  return (
    <div className="mt-4 space-y-3 rounded-lg border border-card-border bg-background/40 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <label htmlFor="active-capacity" className="text-body-sm font-semibold text-foreground">
            {t("activeCapacity", { percent })}
          </label>
          <InfoTooltip
            width={260}
            trigger={
              <span className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted">
                ?
              </span>
            }
          >
            <p className="text-body-sm text-muted">
              {t("recoveryExplanation")}{" "}
              {t("mothballHelp", { percent: COLD_CAPACITY_UPKEEP_FRACTION * 100 })}
            </p>
          </InfoTooltip>
        </div>
        <span
          className="text-body-sm tabular-nums text-muted"
          title={`${formatUnits(((plants.capacityUnits ?? 0) * percent) / 100)} ${CAPACITY_UNIT_LABEL} at full run`}
        >
          {t("activePlants", {
            active: activeCount,
            total: totalPlants,
          })}
        </span>
      </div>

      <Slider
        id="active-capacity"
        min={0}
        max={100}
        step={1}
        value={percent}
        onChange={(event) => setPercent(Number(event.target.value))}
        disabled={busy}
        variant="primary"
        className="w-full"
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {!plants.mothballed && onMothball ? (
            <button
              type="button"
              disabled={busy}
              onClick={onMothball}
              className="inline-flex items-center gap-1 rounded-md border border-warning/50 bg-warning/10 px-2 py-0.5 text-body-sm font-semibold text-warning transition-colors hover:bg-warning/20 disabled:opacity-50"
            >
              <PauseCircle className="h-3.5 w-3.5" aria-hidden />
              Mothball (0%)
            </button>
          ) : plants.mothballed && onReactivate ? (
            <button
              type="button"
              disabled={busy}
              onClick={onReactivate}
              className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2 py-0.5 text-body-sm font-semibold text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
            >
              <PlayCircle className="h-3.5 w-3.5" aria-hidden />
              Reactivate (100%)
            </button>
          ) : null}
          <div
            className={`${PILL_TRACK} border border-card-border`}
            role="group"
            aria-label="Capacity presets"
          >
            {CAPACITY_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={busy}
                aria-pressed={percent === preset}
                onClick={() => setPercent(preset)}
                className={`px-2 py-0.5 text-body-sm tabular-nums disabled:opacity-50 ${pillClass(percent === preset)}`}
              >
                {preset}%
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {coldPerTurn != null && (
            <span className="text-body-sm tabular-nums text-muted">
              {t("coldCost", { amount: formatAmount(coldPerTurn) })}
            </span>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || current === percent}
            onClick={handleApply}
          >
            {t("applyCapacity")}
          </Button>
        </div>
      </div>
    </div>
  );
}
