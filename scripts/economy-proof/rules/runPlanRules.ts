/** How hard each plant runs next turn, by the game's own planning rules, from how its last turn went. */
import { ownDemandRunShare } from "@/lib/market/producerMarket/captiveDeliveryRules";
import {
  jointRunShare,
  lineSlices,
  type JointReceipt,
} from "@/lib/market/producerMarket/jointRunRules";
import {
  demandPlanRunShare,
  glutTurnsThrough,
  LOW_USE_RUN_FLOOR,
  nextRunShare,
  OUTPUT_RUN_FLOOR,
  pacedRunShare,
  planBaseRunShare,
  planRecoveryRunShare,
} from "@/lib/market/producerMarket/outputResponseRules";
import { lossWithUnsoldOutput } from "@/lib/market/producerMarket/oversupplyCutRules";
import { plantPressure, shortageGrowth } from "@/lib/market/producerMarket/shortageGrowthRules";
import { captivePlanningReceipt } from "@/lib/turn/corporation/rules/producerPlanningReceipt";

/** The switches that decide how a plant plans its run, as the turn saw them. */
export interface RunStages {
  runPlanStage?: number;
  demandPlanStage?: number;
  shortageGrowthStage?: number;
  captiveDeliveryStage?: number;
  jointRunStage?: number;
  jointValueCostStage?: number;
  lowUseCostStage?: number;
  runPaceDrop?: number;
}
export const RUN_STAGES = [
  "runPlanStage",
  "demandPlanStage",
  "shortageGrowthStage",
  "captiveDeliveryStage",
  "jointRunStage",
  "jointValueCostStage",
  "lowUseCostStage",
  "runPaceDrop",
] as const satisfies readonly (keyof RunStages)[];

interface Around {
  stages: RunStages;
  /** Turns of sales a plant may hold in stock. */
  stockCoverTurns?: number;
  /** Plants ride out a short squeeze on their margin. */
  resilient: boolean;
  pressureByBook: ReadonlyMap<string, number>;
}

type Receipt = JointReceipt & { priorGlutTurns?: number };

/** Follows the order of the game's own preparation: plan, joint lines, own sites, then pace. */
export function plannedRun(receipt: Receipt, around: Around): { run: number; glutTurns?: number } {
  const { stages } = around;
  const on = (stage: number | undefined) => (stage ?? 0) >= 1;
  const floor = on(stages.lowUseCostStage) ? LOW_USE_RUN_FLOOR : OUTPUT_RUN_FLOOR;
  const captive = on(stages.captiveDeliveryStage) ? captivePlanningReceipt(receipt) : null;
  const last = captive ?? receipt;
  const fromPlan = on(stages.runPlanStage);
  const runOf = (one: Receipt) => {
    const products = one.products as Parameters<typeof plantPressure>[0];
    const soldOutGrowth = on(stages.shortageGrowthStage)
      ? shortageGrowth(plantPressure(products, around.pressureByBook))
      : undefined;
    if (!fromPlan)
      return on(stages.demandPlanStage)
        ? demandPlanRunShare(one, floor, soldOutGrowth)
        : nextRunShare(one, floor);
    return planRecoveryRunShare(one, {
      floor,
      soldOutGrowth,
      demandPlan: on(stages.demandPlanStage),
      ...((stages.runPlanStage ?? 0) >= 2
        ? { stockCoverTurns: Math.max(1, around.stockCoverTurns ?? 1) }
        : {}),
      ...((stages.runPlanStage ?? 0) >= 3 ? { lossCutBelowSales: true } : {}),
      ...(around.resilient ? { resilientProfitability: true } : {}),
    });
  };
  const whole = runOf(last);
  const marginal = (stages.jointRunStage ?? 0) >= 2;
  const joint =
    whole !== 1 &&
    on(stages.jointRunStage) &&
    (last.products?.length ?? 0) > 1 &&
    (last.producedUnits ?? 0) > 0
      ? jointRunShare(
          whole,
          last,
          lineSlices(
            last,
            on(stages.captiveDeliveryStage),
            marginal,
            around.resilient || on(stages.jointValueCostStage)
          ),
          (line) => runOf(line.receipt),
          marginal
        )
      : whole;
  const own =
    captive && !lossWithUnsoldOutput(receipt)
      ? ownDemandRunShare(captive, planBaseRunShare(captive, floor))
      : 0;
  const run = pacedRunShare(Math.max(joint, own), last, stages.runPaceDrop ?? 0, floor, fromPlan);
  return fromPlan ? { run, glutTurns: glutTurnsThrough(last) } : { run };
}

interface Bills {
  outputMultiplier: number;
  labourCost: number;
  otherOperatingCost: number;
  idleOperatingCost?: number;
  reserveEligibleUpkeep?: number;
}

/** A plant run harder makes more and pays more wages and upkeep. Standing idle costs the same. */
export function atRun<P extends Bills>(plan: P, before: number, after: number): P {
  const by = after / before;
  const idle = plan.idleOperatingCost ?? 0;
  const scaled = {
    ...plan,
    outputMultiplier: plan.outputMultiplier * by,
    labourCost: plan.labourCost * by,
    otherOperatingCost: (plan.otherOperatingCost - idle) * by + idle,
  };
  if (plan.reserveEligibleUpkeep !== undefined)
    scaled.reserveEligibleUpkeep =
      Math.min(idle, plan.reserveEligibleUpkeep) +
      Math.max(0, plan.reserveEligibleUpkeep - idle) * by;
  return scaled;
}
