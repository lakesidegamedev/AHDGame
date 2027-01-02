"use client";

import {
  orderPlantUnitSize,
  plantBuildProgress,
  wholeBuiltPlantCount,
} from "@/lib/corporations/rules/plantBuildProgress";
import { computeRawFacilityWear } from "@/lib/corporations/rules/sectorMoneySummary";
import { useTranslations } from "next-intl";
import { COLD_CAPACITY_UPKEEP_FRACTION } from "@/lib/corporations/investment/rules";
import CapacityRecovery from "../components/CapacityRecovery";
import { useState, type ReactNode } from "react";
import RetirePlantsDialog from "../components/RetirePlantsDialog";
import Link from "next/link";
import { InfoTooltip } from "@/components/InfoTooltip";
import { Button } from "@/components/ui/Button";
import { UnionEmblem } from "@/components/unions/UnionEmblem";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Factory, PauseCircle, PlayCircle, ShieldCheck, X } from "lucide-react";
import type { CommodityFlow, PlantsData } from "../types";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import {
  capitalizeFacility,
  facilityPlural,
  facilitySingular,
  facilityVocabulary,
} from "@/lib/constants/facilityVocabulary";
import RunMeter from "../components/RunMeter";
import RunReport from "../components/RunReport";
import StateLabourPool, { poolOversubscribed } from "../components/StateLabourPool";
import type { StateLabourPoolView } from "@/lib/labour/rules/stateLabourPool";
import DetailsDisclosure from "../components/DetailsDisclosure";
import { formatPercent } from "@/lib/ui/numbers";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commoditiesCore";
import { fmtUnits, fmtPct, buildOrderMoney, withAnchorAmount } from "../lib/plants";
import { plantSizeForSector, sectorPlantCount } from "@/lib/constants/facilityQuantum";

interface PlantPanelProps {
  plants: PlantsData;
  /** Commodity-ledger output after media, embargo and other market scaling. */
  marketSupplies?: CommodityFlow[];
  /** Drives the facility noun. A retail sector says "stores", not "plants". */
  sectorType: OperatingSectorType;
  mediaAdvertisingCampaignFactor?: number;
  /** The national industry union covering this workforce, vacant or led. */
  unionId?: string | null;
  unionName?: string | null;
  /** Worker-wide wage multiplier for this local, where 1.00 is baseline. */
  averageWageLevel: number;
  /** The state's shared labour pool, shown when this sector has unfilled jobs. */
  stateLabourMarket?: StateLabourPoolView | null;
  stateName?: string;
  isCeo: boolean;
  /** True while any capacity command is in flight. */
  busy: boolean;
  /** Last capacity-command error, or empty. */
  message: string;
  onOpenBuild?: () => void;
  onCancelOrder: (orderIndex: number) => void;
  onTopUpOrder?: (orderIndex: number, amountLocal: number) => void | Promise<unknown>;
  liquidCurrencyCode?: string | null;
  /** Current production policy level, to explain output above capacity. */
  productionPolicyLevel?: number;
  onMothball: () => void;
  onReactivate: () => void;
  onResize?: (activePercent: number) => void;
  onRetire?: (count: number, snapshot: string) => Promise<boolean>;
}

/**
 * The plant panel: built facilities, today's run meter with named idle causes,
 * key site stats, build queue, and unified 0-100% capacity / mothball control.
 */
export default function PlantPanel({
  plants,
  marketSupplies = [],
  sectorType,
  mediaAdvertisingCampaignFactor = 1,
  unionId,
  unionName,
  averageWageLevel,
  stateLabourMarket,
  stateName,
  isCeo,
  busy,
  message,
  onCancelOrder,
  onTopUpOrder,
  liquidCurrencyCode,
  productionPolicyLevel = 0,
  onMothball,
  onReactivate,
  onResize,
  onRetire,
}: PlantPanelProps) {
  const t = useTranslations("corporations.sectorInvestment");
  const [retirementOpen, setRetirementOpen] = useState(false);
  const [topUpOpenIndex, setTopUpOpenIndex] = useState<number | null>(null);
  const [topUpInput, setTopUpInput] = useState("");
  const plantSizing = {
    sectorType,
    strategyId: plants.strategyId,
  };
  const unitsPerPlant = plantSizeForSector(plantSizing);
  const ownedPlantCount = wholeBuiltPlantCount(
    sectorPlantCount({
      ...plantSizing,
      plantCount: plants.plantCount,
      capacityUnits: plants.capacityUnits,
    }),
    plants.buildQueue,
    unitsPerPlant
  );
  const orderPlants = (o: { unitsOrdered: number; unitsDelivered: number; plantUnits?: number }) =>
    plantBuildProgress([o], unitsPerPlant);
  const plantsBeingBuilt = plants.buildQueue.reduce((s, o) => s + orderPlants(o).building, 0);
  const { formatAmount } = useCurrency();
  const vocab = facilityVocabulary(sectorType);
  const sites = facilityPlural(sectorType);
  const siteSingular = facilitySingular(sectorType);
  const money = (anchor: number) => formatAmount(anchor);
  const moneyWithAnchor = (anchor: number) => withAnchorAmount(money(anchor), anchor);
  const mothballed = plants.mothballed;
  const idleRetirement = plants.idleRetirement;
  const hasRun = plants.producedUnits != null;
  const workersDesired = plants.workersDesired ?? plants.workers;
  const labourStaffingFactor =
    plants.labourStaffingFactor ??
    (workersDesired > 0 ? Math.min(1, plants.workers / workersDesired) : 1);
  const staffingShortfall =
    workersDesired > 0 && plants.workers < workersDesired ? 1 - plants.workers / workersDesired : 0;
  const mediaAdvertisingSupply =
    sectorType === "media"
      ? marketSupplies.find((supply) => supply.commodity === "advertising")
      : undefined;
  const primaryMediaSupply =
    sectorType === "media"
      ? (mediaAdvertisingSupply ?? marketSupplies.find((supply) => supply.units > 0))
      : undefined;
  const mediaLedgerShare =
    hasRun && primaryMediaSupply && (plants.producedUnits ?? 0) > 0
      ? primaryMediaSupply.units / (plants.producedUnits ?? 1)
      : null;
  const countedCampaigns =
    sectorType === "media" && hasRun ? (mediaAdvertisingSupply?.units ?? 0) : null;

  const wearRate = computeRawFacilityWear(ownedPlantCount, plants.depreciationPerTurn);
  const wearPerTurnLabel = fmtUnits(
    wearRate.rawFacilitiesPerTurn,
    wearRate.rawFacilitiesPerTurn < 10 ? 1 : 0
  );
  const wearPerDayLabel = fmtUnits(
    wearRate.rawFacilitiesPerDay,
    wearRate.rawFacilitiesPerDay < 10 ? 1 : 0
  );

  return (
    <div
      className={`rounded-xl border bg-card p-4 shadow-card transition-opacity sm:p-6 ${
        mothballed ? "border-muted/40" : "border-card-border"
      }`}
    >
      {/* Header */}
      {plants.operatingLimit && (
        <p className="mb-4 rounded-lg border border-warning/40 px-3 py-2 text-body-sm">
          {plants.operatingLimit.billId ? (
            <>
              This site can use up to {plants.operatingLimit.percent}% of its installed capacity
              until turn {plants.operatingLimit.expiresTurn}.{" "}
              <Link className="underline" href={`/congress/bills/${plants.operatingLimit.billId}`}>
                View operating limit bill
              </Link>
            </>
          ) : plants.operatingLimit.sanctions ? (
            `Your home country and this country have full sanctions on each other. This site can use up to ${plants.operatingLimit.percent}% of its installed capacity until they are lifted. You can still sell it.`
          ) : plants.operatingLimit.percent > 0 ? (
            `The host government acted on your licence here. This site can use up to ${plants.operatingLimit.percent}% of its installed capacity until turn ${plants.operatingLimit.expiresTurn}. You can still sell it.`
          ) : (
            `The host government revoked your licence here. This site stands idle until turn ${plants.operatingLimit.expiresTurn}. You still own it and can sell it.`
          )}
        </p>
      )}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-heading font-bold text-foreground">
            <Factory className="h-4 w-4 text-muted" aria-hidden />
            Your {sites}
          </h2>
          <p className="mt-1 flex flex-wrap items-baseline gap-2">
            <span className="text-display font-bold tabular-nums text-foreground">
              {fmtUnits(ownedPlantCount)}
            </span>
            <InfoTooltip
              width={260}
              trigger={
                <span className="cursor-help border-b border-dotted border-muted/40 text-body-sm text-muted">
                  {ownedPlantCount === 1 ? siteSingular : sites}{" "}
                  {mothballed ? "in cold storage" : "built"}
                </span>
              }
            >
              <p className="text-muted">
                Together they can make {fmtUnits(plants.capacityUnits)} units a day. One{" "}
                {siteSingular} makes about {fmtUnits(unitsPerPlant)}.
              </p>
            </InfoTooltip>
            {plantsBeingBuilt > 0 && (
              <span className="text-body-sm text-muted">
                · {fmtUnits(plantsBeingBuilt)} more still being built, not counted here
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mothballed && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-muted/40 bg-muted/10 px-2.5 py-1 text-body-sm font-semibold uppercase tracking-wide text-muted">
              <PauseCircle className="h-3 w-3" aria-hidden /> Mothballed
            </span>
          )}
          {plants.governor.active && (
            <InfoTooltip
              width={280}
              trigger={
                <span className="inline-flex cursor-help items-center gap-1.5 rounded-full border border-info/30 bg-info/10 px-2.5 py-1 text-body-sm font-semibold uppercase tracking-wide text-info">
                  <ShieldCheck className="h-3 w-3" aria-hidden /> Market support ·{" "}
                  {plants.governor.turnsRemaining}
                </span>
              }
            >
              <p className="mb-1 font-semibold text-foreground">Market support</p>
              <p className="text-muted">
                This sector recently moved onto the new market. For {plants.governor.turnsRemaining}{" "}
                more turns your income is held close to what it was, so a bad first week cannot wipe
                you out. The support fades to nothing over that time.
              </p>
            </InfoTooltip>
          )}
        </div>
      </div>

      {/* Today's run: unified single capacity/output bar */}
      <div
        className={`rounded-lg border border-card-border bg-card-muted/60 p-4 ${
          mothballed ? "opacity-70" : ""
        }`}
      >
        <p className="mb-2 text-body-sm font-medium text-muted">Today&apos;s run</p>
        {hasRun ? (
          <>
            {plants.runReport && (
              <RunReport
                report={plants.runReport}
                capacityUnits={plants.capacityUnits ?? 0}
                producedUnits={plants.producedUnits ?? 0}
                idleCauses={plants.idleCauses}
                sectorType={sectorType}
                mothballed={mothballed}
                productionPolicyLevel={productionPolicyLevel}
              />
            )}
            <RunMeter
              capacityUnits={plants.capacityUnits ?? 0}
              producedUnits={plants.producedUnits ?? 0}
              soldUnits={plants.soldUnits ?? 0}
              ownSiteUnits={plants.ownSiteUnits ?? 0}
              idleCauses={plants.idleCauses}
              sectorType={sectorType}
              localMarketOutputs={plants.localMarketOutputs}
              dimmed={mothballed}
              productionPolicyLevel={productionPolicyLevel}
            />
            {primaryMediaSupply && (
              <div className="mt-3 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-body-sm text-foreground">
                <p className="font-semibold">
                  Commodity ledger output: {primaryMediaSupply.label}{" "}
                  {fmtUnits(primaryMediaSupply.units)} {primaryMediaSupply.unit}/day
                  {mediaLedgerShare != null ? ` (${fmtPct(mediaLedgerShare)} of today's run)` : ""}
                </p>
                <p className="mt-1 text-muted">{t("mediaAdvertisingExplanation")}</p>
              </div>
            )}
            {countedCampaigns != null && (
              <p className="mt-2 text-body-sm text-muted">
                {t("advertisingCampaignsCounted", {
                  units: fmtUnits(countedCampaigns),
                  factor: fmtPct(mediaAdvertisingCampaignFactor),
                })}
              </p>
            )}
          </>
        ) : (
          <p className="rounded-lg border border-dashed border-card-border px-3 py-4 text-center text-body-sm text-muted">
            Your first run shows here after the next turn.
          </p>
        )}
      </div>

      {isCeo && !mothballed && plants.autopilotHoldUntilTurn != null && (
        <div className="mt-4 rounded-lg border border-card-border bg-muted/10 px-3 py-2 text-body-sm text-foreground">
          Autopilot will leave this sector running until turn {plants.autopilotHoldUntilTurn}. You
          restarted it, so autopilot will not park it before then. You can still park it yourself.
        </div>
      )}

      {isCeo && !mothballed && idleRetirement && (
        <div className="mt-4 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-body-sm text-foreground">
          {idleRetirement.retiredUnits > 0 ? (
            <p>
              About{" "}
              {fmtUnits(
                idleRetirement.retiredUnits / unitsPerPlant,
                idleRetirement.retiredUnits / unitsPerPlant < 10 ? 1 : 0
              )}{" "}
              {sites}&apos; worth of output retired last turn because buyers here have not taken it
              for {idleRetirement.turns} turns. Retirement continues a little each turn until your{" "}
              {sites} are close to what they sell. Parked {sites} are not retired
              {onResize ? ", so park any you want to keep" : ""}.
            </p>
          ) : (
            <p>
              Sales here are below this plant&apos;s run. If that lasts{" "}
              {Math.max(1, idleRetirement.graceTurns - idleRetirement.turns + 1)} more turn
              {idleRetirement.graceTurns - idleRetirement.turns === 0 ? "" : "s"}, unused output
              starts to retire a little each turn.
              {onResize ? ` Park ${sites} below to keep them.` : ""}
            </p>
          )}
        </div>
      )}

      {mothballed && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-muted/40 bg-muted/10 p-4">
          <p className="text-body-sm text-foreground">
            {capitalizeFacility(sites)} here are in cold storage. They make nothing and pay{" "}
            {fmtPct(COLD_CAPACITY_UPKEEP_FRACTION)} of normal upkeep. Turn them back on when you
            want to run again.
          </p>
          {isCeo && (
            <Button variant="primary" size="sm" onClick={onReactivate} isLoading={busy}>
              <PlayCircle className="mr-1.5 h-4 w-4" aria-hidden /> Turn {sites} back on
            </Button>
          )}
        </div>
      )}

      {/* Stats grid */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat
          label="Workforce"
          value={fmtUnits(plants.workers)}
          sub={
            <div className="space-y-1">
              <span className="block">
                {plants.unionizationPct > 0
                  ? `${plants.unionizationPct.toFixed(0)}% in a union`
                  : "No union pressure"}
              </span>
              {unionId && unionName && (
                <Link
                  href={`/unions/${unionId}`}
                  title={unionName}
                  className="flex min-w-0 items-center gap-1.5 font-medium text-foreground transition-colors hover:text-primary"
                >
                  <UnionEmblem name={unionName} sectorType={sectorType} size="xs" />
                  <span className="line-clamp-2">{unionName}</span>
                </Link>
              )}
              <span className="block tabular-nums">
                Avg wage level {averageWageLevel.toFixed(2)}×
              </span>
              {staffingShortfall > 0.001 && (
                <span className="block tabular-nums text-warning">
                  {fmtUnits(plants.workers)} of {fmtUnits(workersDesired)} jobs filled (
                  {fmtPct(labourStaffingFactor)})
                </span>
              )}
            </div>
          }
          help={`Workers staffing your ${sites}. Each ${siteSingular} needs about ${fmtUnits(plants.laborIntensity * unitsPerPlant)} workers.`}
        />
        <Stat
          label="Wear and tear"
          value={`−${wearRate.wearPctPerTurn.toFixed(2)}%`}
          sub="per turn"
          help={
            ownedPlantCount > 0 && wearRate.rawFacilitiesPerTurn > 0
              ? `About ${wearPerTurnLabel} ${sites} wear down each turn (${wearPerDayLabel}/day) if you do not invest. Build at least this much to stand still.`
              : `The share of your ${sites}' output that wears out every turn if you do not invest. Build at least this much to stand still.`
          }
        />
        <Stat
          label="Being built"
          value={fmtUnits(plantsBeingBuilt)}
          sub={
            plants.constructionInProgressAnchor > 0
              ? `${moneyWithAnchor(plants.constructionInProgressAnchor)}, for what is still to arrive`
              : "nothing on order"
          }
          help={`${vocab.plural.charAt(0).toUpperCase()}${vocab.plural.slice(1)} you have paid for that are still under construction. They arrive a few at a time and are finished on the turn shown in the build list.`}
        />
      </div>

      {staffingShortfall > 0.001 &&
        (stateLabourMarket ? (
          <div className="mt-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-body-sm text-foreground">
            <p className="mb-2 font-semibold">
              {poolOversubscribed(stateLabourMarket)
                ? "Local worker shortage is limiting this run."
                : "Staffing is still catching up with your jobs, which limits this run."}
            </p>
            <StateLabourPool pool={stateLabourMarket} stateName={stateName ?? "this state"} />
          </div>
        ) : (
          <p className="mt-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-body-sm text-foreground">
            Local worker shortage is limiting this run. Higher pay can win a larger share of the
            available workforce, while participation and migration respond gradually over future
            turns.
          </p>
        ))}

      {/* Build queue */}
      {plants.buildQueue.length > 0 && (
        <div className="mt-4">
          <p className="mb-2 text-body-sm font-medium text-muted">
            Under construction
            {plants.buildQueue.length > 1 ? ` · ${plants.buildQueue.length} separate orders` : ""}
          </p>
          <ul className="space-y-2">
            {plants.buildQueue.map((o) => {
              const unitsPerTurn = o.unitsPerTurn > 0 ? o.unitsPerTurn : null;
              const orderUnitsPerPlant = orderPlantUnitSize(o, unitsPerPlant);
              const isLegacyQuantum = orderUnitsPerPlant !== unitsPerPlant;
              const { ordered: sitesOrdered, built: sitesDelivered } = orderPlants(o);
              const orderMoney = buildOrderMoney(o);
              const sitesPerTurn = unitsPerTurn != null ? unitsPerTurn / orderUnitsPerPlant : null;
              const orderedNoun = sitesOrdered === 1 ? vocab.singular : vocab.plural;
              return (
                <li
                  key={`${o.orderIndex}-${o.startTurn}`}
                  className="rounded-lg border border-card-border bg-background/40 p-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-body-sm font-semibold text-foreground">
                        {o.turnsRemaining > 0
                          ? `${fmtUnits(Math.floor(sitesDelivered + 1e-9))} of ${fmtUnits(sitesOrdered)} ${orderedNoun} finished`
                          : `${fmtUnits(sitesOrdered)} ${orderedNoun}`}
                      </p>
                      <p className="text-body-sm text-muted">
                        {plants.buildQueue.length > 1 ? `Ordered turn ${o.startTurn} · ` : ""}
                        {isLegacyQuantum
                          ? `legacy ${fmtUnits(orderUnitsPerPlant)}-unit ${orderedNoun} · `
                          : ""}
                        {o.turnsRemaining > 0
                          ? sitesPerTurn != null
                            ? `${
                                sitesPerTurn < 1
                                  ? `1 ${vocab.singular} arriving every ${Math.max(2, Math.round(1 / sitesPerTurn))} turns`
                                  : `about ${fmtUnits(sitesPerTurn, sitesPerTurn < 10 ? 1 : 0)} ${sitesPerTurn === 1 ? vocab.singular : vocab.plural} arriving each turn`
                              } · done on turn ${o.onlineTurn} (${o.turnsRemaining} to go) · only finished ${vocab.plural} run · paid ${moneyWithAnchor(orderMoney.paid)}`
                            : `ready on turn ${o.onlineTurn} (${o.turnsRemaining} to go) · only finished ${vocab.plural} run · paid ${moneyWithAnchor(orderMoney.paid)}`
                          : `arrives next turn · paid ${moneyWithAnchor(orderMoney.paid)}`}
                      </p>
                      {o.accelerated && o.acceleratedFromTurn != null && (
                        <p className="mt-1 text-body-sm text-warning">
                          {`Brought forward to turn ${o.onlineTurn} (was turn ${o.acceleratedFromTurn}): this market is short of what these ${sites} make, so the remaining build time was halved.`}
                        </p>
                      )}
                      {o.capexMode === "material_v1" && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-body-sm">
                          <span className="rounded border border-card-border bg-card px-2 py-0.5 text-muted">
                            Escrow left: {moneyWithAnchor(o.escrowAnchor ?? 0)}
                            {o.spentOnMaterialsAnchor != null
                              ? ` · Spent: ${moneyWithAnchor(o.spentOnMaterialsAnchor)}`
                              : ""}
                          </span>
                          {o.awaitingFunding && (
                            <span className="rounded border border-warning/40 bg-warning/10 px-2 py-0.5 font-semibold text-warning">
                              Paused: awaiting escrow top-up
                            </span>
                          )}
                          {o.bottleneckCommodity && (
                            <span className="rounded border border-info/40 bg-info/10 px-2 py-0.5 font-medium text-info">
                              {`Bottleneck: ${
                                COMMODITY_LABELS[o.bottleneckCommodity as CommodityType] ??
                                o.bottleneckCommodity
                              }`}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {isCeo && o.capexMode === "material_v1" && onTopUpOrder && (
                        <button
                          type="button"
                          onClick={() => {
                            if (topUpOpenIndex === o.orderIndex) {
                              setTopUpOpenIndex(null);
                            } else {
                              const suggested = Math.max(
                                1000,
                                Math.round((o.initialEscrowAnchor ?? o.costPaidAnchor) * 0.25)
                              );
                              setTopUpInput(String(suggested));
                              setTopUpOpenIndex(o.orderIndex);
                            }
                          }}
                          disabled={busy}
                          className="inline-flex shrink-0 items-center rounded-md border border-card-border px-2 py-1 text-body-sm font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary disabled:opacity-40"
                        >
                          Top up escrow
                        </button>
                      )}
                      {isCeo && o.turnsRemaining > 0 && (
                        <button
                          type="button"
                          onClick={() => onCancelOrder(o.orderIndex)}
                          disabled={busy}
                          title={
                            o.capexMode === "material_v1"
                              ? `Cancel the order placed on turn ${o.startTurn}. You keep what is already built and 100% of remaining material escrow (${moneyWithAnchor(o.escrowAnchor ?? 0)}) is refunded.`
                              : `Cancel the order placed on turn ${o.startTurn}. You keep what is already built and get 75% of what you paid for the unbuilt part back: ${moneyWithAnchor(orderMoney.refund)}.`
                          }
                          aria-label={`Cancel the order placed on turn ${o.startTurn}`}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-card-border px-2 py-1 text-body-sm font-medium text-muted transition-colors hover:border-error/40 hover:text-error disabled:opacity-40"
                        >
                          <X className="h-3 w-3" aria-hidden /> Cancel
                        </button>
                      )}
                    </div>
                  </div>
                  {isCeo &&
                    o.capexMode === "material_v1" &&
                    onTopUpOrder &&
                    topUpOpenIndex === o.orderIndex && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-card-border bg-card p-2">
                        <label className="text-body-sm text-muted">
                          Add ({liquidCurrencyCode ?? "local"}):
                        </label>
                        <input
                          type="number"
                          min={1}
                          step="any"
                          value={topUpInput}
                          onChange={(e) => setTopUpInput(e.target.value)}
                          aria-label="Escrow top-up amount"
                          className="w-36 rounded border border-card-border bg-background px-2 py-1 text-body-sm tabular-nums text-foreground"
                        />
                        <Button
                          size="sm"
                          disabled={busy || !(Number(topUpInput) > 0)}
                          onClick={() => {
                            const amount = Number(topUpInput);
                            if (amount > 0) {
                              void onTopUpOrder(o.orderIndex, amount);
                              setTopUpOpenIndex(null);
                            }
                          }}
                        >
                          Fund escrow
                        </Button>
                      </div>
                    )}
                  {o.capexMode === "material_v1" &&
                    o.bomTotal &&
                    Object.keys(o.bomTotal).length > 0 && (
                      <div className="mt-2.5 grid gap-1.5 sm:grid-cols-2">
                        {Object.entries(o.bomTotal)
                          .filter(([, total]) => typeof total === "number" && total > 0)
                          .map(([commodity, total]) => {
                            const target = total ?? 0;
                            const delivered = Math.max(0, o.bomDelivered?.[commodity] ?? 0);
                            const pct = target > 0 ? Math.min(100, (delivered / target) * 100) : 0;
                            const label = COMMODITY_LABELS[commodity as CommodityType] ?? commodity;
                            return (
                              <div
                                key={commodity}
                                className="rounded border border-card-border/70 bg-card/60 px-2 py-1 text-body-sm"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="truncate font-medium text-foreground">
                                    {label}
                                  </span>
                                  <span className="shrink-0 tabular-nums text-muted">
                                    {fmtUnits(delivered)} / {fmtUnits(target)} (
                                    {formatPercent(pct, 0)})
                                  </span>
                                </div>
                                <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-track">
                                  <div
                                    className="h-full bg-primary transition-[width] duration-300"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    )}
                  <div
                    className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-track"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(o.progress * 100)}
                    aria-label={`${Math.round(o.progress * 100)}% of the ordered capacity has arrived`}
                  >
                    <div
                      className="h-full bg-info transition-[width] duration-500"
                      style={{ width: `${o.progress * 100}%` }}
                    />
                  </div>
                  <p className="mt-1 text-body-sm text-muted">
                    Bar: {Math.round(o.progress * 100)}% of the ordered capacity has arrived. A{" "}
                    {vocab.singular} only runs once it is finished, and the bar is not the share
                    paid.
                  </p>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-body-sm text-muted">{t("cancelHelp")}</p>
        </div>
      )}

      {message && (
        <p className="mt-4 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-body-sm text-error">
          {message}
        </p>
      )}

      {/* Unified active capacity + mothball control */}
      {isCeo && onResize ? (
        <CapacityRecovery
          key={`${plants.mothballed}:${plants.activeCapacityPercent}`}
          plants={plants}
          sizing={plantSizing}
          busy={busy}
          onResize={onResize}
          onMothball={onMothball}
          onReactivate={onReactivate}
        />
      ) : isCeo && !mothballed ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-card-border pt-4">
          <Button variant="secondary" size="sm" onClick={onMothball} disabled={busy}>
            <PauseCircle className="mr-1.5 h-4 w-4" aria-hidden /> Mothball (0%)
          </Button>
          <p className="text-body-sm text-muted">
            {t("mothballHelp", { percent: COLD_CAPACITY_UPKEEP_FRACTION * 100 })}
          </p>
        </div>
      ) : null}

      {isCeo && onRetire && plants.retirement && (
        <div className="mt-4">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => setRetirementOpen(true)}
          >
            Retire {sites}
          </Button>
          {retirementOpen && (
            <RetirePlantsDialog
              quote={plants.retirement}
              sectorType={sectorType}
              busy={busy}
              error={message}
              onClose={() => setRetirementOpen(false)}
              onRetire={onRetire}
            />
          )}
        </div>
      )}

      <DetailsDisclosure className="mt-4">
        <dl className="space-y-1.5 text-body-sm">
          <DetailRow label="Made this turn" value={`${fmtUnits(plants.producedUnits)} units`} />
          <DetailRow label="Sold this turn" value={`${fmtUnits(plants.soldUnits)} units`} />
          <DetailRow label="Share of units offered that sold" value={fmtPct(plants.fillRate)} />
          <DetailRow label="Idle capacity" value={`${fmtUnits(plants.idleUnits)} units`} />
          <DetailRow label="Staff per unit of capacity" value={plants.laborIntensity.toFixed(3)} />
          <DetailRow label="Turn" value={`${plants.currentTurn}`} />
        </dl>
      </DetailsDisclosure>
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  help,
}: {
  label: string;
  value: string;
  sub: ReactNode;
  help: string;
}) {
  return (
    <div className="rounded-lg border border-card-border bg-background/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-body font-semibold text-foreground">{label}</span>
        <InfoTooltip
          width={260}
          trigger={
            <span
              className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted"
              aria-label={`About ${label}`}
            >
              ?
            </span>
          }
        >
          <p className="mb-1 font-semibold text-foreground">{label}</p>
          <p className="text-muted">{help}</p>
        </InfoTooltip>
      </div>
      <p className="mt-1 text-body-lg font-bold tabular-nums text-foreground">{value}</p>
      <div className="text-body-sm text-muted">{sub}</div>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="tabular-nums text-foreground">{value}</dd>
    </div>
  );
}
