import type { Db } from "mongodb";
import { runInAuditContext } from "@/lib/observability/context";
import {
  accumulateGeneralElectionVotes,
  recordPrimarySnapshots,
} from "@/lib/turn/primaryResolution";
import { withSubhourAdmission, type SubhourAdmission } from "@/lib/turn/subhour/admission";

/**
 * Half-hour election results tick. Between hourly turns, bank the early half
 * of the coming turn's vote slice so results move every 30 minutes, across all
 * general election engines and open non-presidential primary windows.
 * The coming turn banks the other half before timers and resolution run, so
 * vote totals, the closing surge, and race deadlines (still on the hour) are
 * unchanged. Campaign money and actions, presidential primary waves, and the
 * presidential primary polling projection stay on the hourly turn.
 *
 * Returns the turn whose early half was banked, or null when the world is
 * inactive, a turn holds the lock, or turns already run every 30 minutes.
 */
export async function runElectionHalfTick(now: Date = new Date(), db?: Db): Promise<number | null> {
  return withSubhourAdmission("election", now, db, bankEarlyVotes);
}

export async function runElectionHalfTickUnderLock(
  admission: SubhourAdmission
): Promise<number | null> {
  return (await admission.claimChildSlot("election")) ? bankEarlyVotes(admission) : null;
}

async function bankEarlyVotes({
  db,
  now,
  currentTurn,
  assertOwned,
}: SubhourAdmission): Promise<number> {
  const turn = currentTurn + 1;
  await runInAuditContext(`election-half-tick:${turn}`, async () => {
    // Primaries run even when a general race failed; the failure still surfaces.
    let generalFailure: unknown;
    try {
      await accumulateGeneralElectionVotes(now, turn, undefined, { slice: "early", db });
    } catch (error) {
      generalFailure = error;
    }
    await assertOwned();
    await recordPrimarySnapshots(now, turn, undefined, { slice: "early", db });
    if (generalFailure) throw generalFailure;
  });
  return turn;
}
