/**
 * Bill Lifecycle Processor (US Congress) — thin dispatcher.
 *
 * The lifecycle state machine now lives in the unified, config-driven engine
 * (src/lib/turn/billLifecycle/engine.ts). US Congress routes through it via
 * US_NATIONAL_CONFIG (house/senate/joint origin → second chamber → presidential
 * window → veto override). This module keeps the public `processBillLifecycle`
 * entry point (called by the turn phase registry) and re-exports the shared
 * helpers that external consumers import from "@/lib/billLifecycle".
 *
 * NPP auto-voting is handled by the unified nppBehavior phase (src/lib/turn/nppBehavior.ts).
 */
import { getDb } from "@/lib/mongodb";
import { getGameStateCore } from "@/lib/gameState";
import { runBillLifecycle, type BillLifecycleResult } from "@/lib/turn/billLifecycle/engine";
import { US_NATIONAL_CONFIG } from "@/lib/countries/us/elections/billLifecycle";
import type { BillLifecycleRuntimeContext } from "@/lib/turn/billLifecycle/types";

// Re-exported for external consumers (admin route, unit tests) that import from
// "@/lib/billLifecycle".
export {
  didPassWithFilibusterCheck,
  notifyPresidentBillAwaitingSignature,
} from "@/lib/turn/billLifecycle/lifecycleHelpers";
export { shouldRouteUsHouseBillDirectlyToExecutive } from "@/lib/turn/billLifecycle/engine";
export type { BillLifecycleResult };

export async function processBillLifecycle(
  now: Date,
  context?: BillLifecycleRuntimeContext
): Promise<BillLifecycleResult> {
  const db = context?.db ?? (await getDb());
  const currentTurn = context?.currentTurn ?? (await getGameStateCore())?.currentTurn ?? 1;
  return runBillLifecycle(db, US_NATIONAL_CONFIG, now, currentTurn, context?.preset, context?.rng);
}
