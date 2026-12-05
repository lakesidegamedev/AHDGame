/**
 * NPP construction finance attempts for one corporation turn: request each
 * selected loan, count the outcomes, and tally why the failures failed.
 *
 * About 900 requests a turn reach this stage and fewer than 30 are funded, and
 * the corporation turn only counted failures, so the binding reason (bank
 * reserves, borrower credit, collateral, quote, missing lender) could not be
 * read. The tally keys the bank's error message with digits stripped, so one
 * reason with different amounts lands in one bucket.
 */
import type { Db } from "mongodb";
import { requestConstructionFinance } from "@/lib/banking/constructionFinance";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { KeyedQueue, runInLanes } from "../settlementLanes";

type FinanceRequest = Omit<
  Parameters<typeof requestConstructionFinance>[0],
  "db" | "enabled" | "requestId" | "preloadedExistingClaim"
>;

export interface NppConstructionFinanceCandidate extends Omit<
  FinanceRequest,
  "collateralCostLocal" | "constructionCostLocal" | "maximumCostLocal"
> {
  costLocal: number;
}

/** Bucket key for a failure message: digits and amounts removed, length capped. */
export function financeFailureReason(error: string | undefined | null): string {
  const text = (error ?? "unknown")
    .replace(/[0-9][0-9.,]*/g, "#")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 120) || "unknown";
}

export async function attemptNppConstructionFinance(input: {
  db: Db;
  turn: number;
  requests: readonly NppConstructionFinanceCandidate[];
  /** Requests that never reached a bank (no lender, over cap), counted as failed. */
  backlogCount: number;
}): Promise<{
  funded: number;
  pending: number;
  failed: number;
  failureReasons: Record<string, number>;
}> {
  let funded = 0;
  let pending = 0;
  let failed = input.backlogCount;
  const failureReasons: Record<string, number> = {};
  if (input.backlogCount > 0)
    failureReasons["not attempted (no lender or over cap)"] = input.backlogCount;
  if (input.requests.length === 0) return { funded, pending, failed, failureReasons };

  const ids = new Map(input.requests.map(({ sector }) => [sector._id.toHexString(), sector._id]));
  const sectors = await corporateSectorsCollection(input.db)
    .find({ _id: { $in: [...ids.values()] } }, { projection: { _id: 1, constructionFinancing: 1 } })
    .toArray();
  const existingBySector = new Map(sectors.map((sector) => [sector._id.toHexString(), sector]));
  const queue = new KeyedQueue();
  const visited = new Set<string>();
  const results: Awaited<ReturnType<typeof requestConstructionFinance>>[] = [];
  const tasks = input.requests.map((candidate, index) => ({ index, candidate }));
  await runInLanes(tasks, 10, async ({ index, candidate }) => {
    const { costLocal, ...rest } = candidate;
    const sectorId = candidate.sector._id.toHexString();
    // Bank and borrower writes can touch the same corporation in different roles.
    const keys = [
      `corp:${candidate.bankId}`,
      `corp:${candidate.corporation._id}`,
      `sector:${sectorId}`,
    ];
    results[index] = await queue.run(keys, () => {
      // Another request for this sector may already have changed the claim.
      const preloadedExistingClaim = visited.has(sectorId)
        ? undefined
        : (existingBySector.get(sectorId) ?? {});
      visited.add(sectorId);
      return requestConstructionFinance({
        ...rest,
        preloadedExistingClaim,
        db: input.db,
        enabled: true,
        requestId: `npp-${input.turn}-${sectorId}`,
        constructionCostLocal: costLocal,
        collateralCostLocal: costLocal,
        maximumCostLocal: costLocal,
      });
    });
  });
  for (const result of results) {
    if (!result.ok) {
      failed += 1;
      const reason = financeFailureReason(result.error);
      failureReasons[reason] = (failureReasons[reason] ?? 0) + 1;
      continue;
    }
    if (result.pending) pending += 1;
    else funded += 1;
  }
  return { funded, pending, failed, failureReasons };
}
