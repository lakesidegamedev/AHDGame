import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";

/** Copy mutable labour collectors so shadow preparation cannot write into the live turn. */
export function isolatedShadowEnv(env: ProducerPhysicalEnv): ProducerPhysicalEnv {
  return {
    ...env,
    labourDemandByState: new Map(env.labourDemandByState),
    labourDemandWageIndexByState: copyStateAccumulators(env.labourDemandWageIndexByState),
    wageIndexByState: copyStateAccumulators(env.wageIndexByState),
    automationIndexByState: copyStateAccumulators(env.automationIndexByState),
    pendingStrikeEvents: [],
    advertisingInput: true,
  };
}

function copyStateAccumulators<T extends { weighted: number; workers: number }>(
  source: ReadonlyMap<string, T>
): Map<string, T>;
function copyStateAccumulators<T extends { weighted: number; workers: number }>(
  source: ReadonlyMap<string, T> | undefined
): Map<string, T> | undefined;
function copyStateAccumulators<T extends { weighted: number; workers: number }>(
  source: ReadonlyMap<string, T> | undefined
): Map<string, T> | undefined {
  if (!source) return undefined;
  const copy = new Map<string, T>();
  for (const [stateId, accumulator] of source) copy.set(stateId, { ...accumulator });
  return copy;
}
