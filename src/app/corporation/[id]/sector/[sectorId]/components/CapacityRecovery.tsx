"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import { COLD_CAPACITY_UPKEEP_FRACTION } from "@/lib/corporations/investment/rules";
import { InfoTooltip } from "@/components/InfoTooltip";
import { SmallButton } from "@/components/corporation/dense/DenseKit";
import { PlantsRunningSlider } from "@/components/corporation/ceo/controls/SiteSliders";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { PlantsData } from "../types";
import type { PlantSizingSector } from "@/lib/constants/facilityQuantum";
import {
  CAPACITY_UNIT_LABEL,
  formatUnits,
  sectorPlantCount,
} from "@/components/corporation/plantsPresentation";

/** One site can park a few plants at a time, finer than the company-wide quarters. */
const SITE_PLANTS_RUNNING_STOPS = Array.from({ length: 21 }, (_, i) => i * 5);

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

  const title = `${formatUnits(((plants.capacityUnits ?? 0) * percent) / 100)} ${CAPACITY_UNIT_LABEL} at full run`;

  return (
    <div className="mt-4 space-y-3 rounded-lg border border-card-border bg-background/40 p-3.5">
      <div>
        <PlantsRunningSlider
          stops={SITE_PLANTS_RUNNING_STOPS}
          value={percent}
          saved={current}
          onChange={setPercent}
          disabled={busy}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm tabular-nums text-muted">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span title={title}>
            {t("activePlants", { active: activeCount, total: totalPlants })}
          </span>
          {coldPerTurn != null && (
            <span>{t("coldCost", { amount: formatAmount(coldPerTurn) })}</span>
          )}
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
        {current !== percent && (
          <div className="flex items-center gap-2">
            <SmallButton disabled={busy} onClick={() => setPercent(current)}>
              Undo
            </SmallButton>
            <SmallButton tone="primary" disabled={busy} onClick={handleApply}>
              {t("applyCapacity")}
            </SmallButton>
          </div>
        )}
      </div>
    </div>
  );
}
