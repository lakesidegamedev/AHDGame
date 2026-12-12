import { envAppropriationsStartTurn, getScopedAppropriationsFlags } from "./runtimeScope";

export function appropriationsStartTurn(): number | null {
  const scoped = getScopedAppropriationsFlags();
  if (scoped !== undefined) return scoped.startTurn;
  return envAppropriationsStartTurn();
}
