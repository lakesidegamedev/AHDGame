/**
 * In-process coordination for graceful phase-boundary turn draining on worker
 * shutdown (SIGTERM / SIGINT).
 *
 * When a container is replaced mid-turn, exiting immediately strands the
 * current phase in `status: "running"`, which triggers a manual-repair hold on
 * the next boot (`TurnHeldForRepairError`). Instead, the worker requests a
 * drain and waits briefly for the active phase to commit `"completed"` and stop
 * before the next phase starts, leaving zero interrupted phases so the next
 * container resumes automatically.
 */

export class TurnShutdownDrainError extends Error {
  constructor(
    readonly signal: string,
    readonly beforePhase?: string
  ) {
    super(
      beforePhase
        ? `Turn worker shutting down (${signal}); pausing cleanly before phase "${beforePhase}"`
        : `Turn worker shutting down (${signal}); pausing cleanly at phase boundary`
    );
    this.name = "TurnShutdownDrainError";
  }
}

let drainSignal: string | null = null;
let activeTurns = 0;
const idleWaiters = new Set<() => void>();

export function requestTurnShutdownDrain(signal: string): void {
  if (drainSignal === null) drainSignal = signal;
}

export function isTurnShutdownDrainRequested(): boolean {
  return drainSignal !== null;
}

export function getTurnShutdownDrainSignal(): string | null {
  return drainSignal;
}

export function beginActiveTurnDrainScope(): () => void {
  activeTurns++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeTurns = Math.max(0, activeTurns - 1);
    if (activeTurns === 0) {
      for (const resolve of idleWaiters) resolve();
      idleWaiters.clear();
    }
  };
}

/**
 * Wait up to `timeoutMs` for any in-flight turn in this process to reach a
 * clean phase boundary and finish releasing/abandoning its lock.
 * Returns `true` if no turn is active (or it finished in time), `false` on timeout.
 */
export function waitForActiveTurnDrain(timeoutMs: number): Promise<boolean> {
  if (activeTurns === 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const onIdle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      idleWaiters.delete(onIdle);
      resolve(false);
    }, timeoutMs);
    idleWaiters.add(onIdle);
  });
}

/** Reset module state between unit tests. */
export function resetTurnShutdownDrainForTests(): void {
  drainSignal = null;
  activeTurns = 0;
  idleWaiters.clear();
}
