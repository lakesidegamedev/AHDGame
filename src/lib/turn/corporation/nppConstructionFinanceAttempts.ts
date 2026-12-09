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
import {
  publishConstructionFinanceRequests,
  requestConstructionFinance,
} from "@/lib/banking/constructionFinance";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { runInLanes } from "../settlementLanes";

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
  const visited = new Set<string>();
  const requests = input.requests.map(({ costLocal, ...candidate }) => {
    const sectorId = candidate.sector._id.toHexString();
    const preloadedExistingClaim = visited.has(sectorId)
      ? undefined
      : (existingBySector.get(sectorId) ?? {});
    visited.add(sectorId);
    return {
      ...candidate,
      preloadedExistingClaim,
      db: input.db,
      enabled: true,
      requestId: `npp-${input.turn}-${sectorId}`,
      constructionCostLocal: costLocal,
      collateralCostLocal: costLocal,
      maximumCostLocal: costLocal,
    };
  });
  const published = await publishConstructionFinanceRequests(input.db, requests);

  // Keep the original order for every shared lender, borrower or site.
  const nextWaveByTarget = new Map<string, number>();
  const waves: number[][] = [];
  requests.forEach((request, index) => {
    const targets = [
      `corp:${request.bankId}`,
      `corp:${request.corporation._id}`,
      `sector:${request.sector._id}`,
    ];
    const wave = Math.max(...targets.map((target) => nextWaveByTarget.get(target) ?? 0));
    (waves[wave] ??= []).push(index);
    for (const target of targets) nextWaveByTarget.set(target, wave + 1);
  });

  const results: Awaited<ReturnType<typeof requestConstructionFinance>>[] = [];
  const blockedPrincipalByBank = new Map<string, number>();
  for (const wave of waves) {
    await runInLanes(wave, 10, async (index) => {
      const request = requests[index]!;
      const bankId = request.bankId.toHexString();
      const blockedAt = blockedPrincipalByBank.get(bankId);
      if (blockedAt !== undefined && request.principal >= blockedAt) {
        results[index] = { ok: false, error: "Bank reserves or liquidity are exhausted" };
        return;
      }
      const finish = published.get(request);
      const result = finish ? await finish() : await requestConstructionFinance(request);
      results[index] = result;
      if (!result.ok && /(?:reserves|liquidity|lendable headroom)/i.test(result.error))
        blockedPrincipalByBank.set(
          bankId,
          Math.min(blockedPrincipalByBank.get(bankId) ?? Infinity, request.principal)
        );
    });
  }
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
