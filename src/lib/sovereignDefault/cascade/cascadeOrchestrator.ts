import { afterCommit } from "@/lib/db/sessionDb";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
/**
 * Sovereign-default cascade orchestrator — runs at crisis-fire time.
 *
 * Write-downs are PAPER losses (holder cash moved at purchase; the bond
 * marketPrice stamp already encodes the loss), so this pipeline records
 * exposure without moving balances:
 *   1. record paper-loss write-downs for the level's bond batch
 *   2. reload affected corps; detect insolvency (only corps that were
 *      already insolvent from operations can trip this — paper losses
 *      cannot make a holder insolvent)
 *   3. for each insolvent corp: flag its still-active corp bonds defaulted
 *   4. recurse with next-level batch (reason "corp-default") if any insolvent
 *
 * Bound at CASCADE_MAX_LEVELS = 3 to prevent runaway cascades. The downstream
 * corporate bond-default lifecycle (CEO decisions, dissolution) is handled by
 * the existing turn engine — Phase 7 only flips the flag.
 */

import { type AnyBulkWriteOperation, type Db, type ObjectId } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import { CASCADE_MAX_LEVELS } from "../constants";
import { applyBondHolderWriteDowns, type WriteDownReport } from "./bondHolderWriteDown";
import { isCorporationInsolvent } from "./insolvency";
import { computeBondWriteDownSeverity, type CascadeReason } from "./writeDownSeverity";
import { emitPerCorpCascadeNews } from "./perCorpCascadeNews";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export interface CascadeInput {
  initialBonds: Bond[];
  reason: CascadeReason;
  currentTurn: number;
  /** Defaulting country code, threaded into per-corp news context (phase 9a). */
  countryCode: string;
  maxDepth?: number;
  deferNews?: boolean;
}

export interface CascadeResult {
  levels: number;
  totalBondsCascaded: number;
  totalCorpsInsolvent: number;
  perLevelReports: WriteDownReport[];
  insolventCorpIdsByLevel: ObjectId[][];
}

export async function runCascade(db: Db, input: CascadeInput): Promise<CascadeResult> {
  const maxDepth = input.maxDepth ?? CASCADE_MAX_LEVELS;

  const result: CascadeResult = {
    levels: 0,
    totalBondsCascaded: 0,
    totalCorpsInsolvent: 0,
    perLevelReports: [],
    insolventCorpIdsByLevel: [],
  };

  let levelBonds = input.initialBonds;
  let levelReason = input.reason;

  while (levelBonds.length > 0 && result.levels < maxDepth) {
    const severity = computeBondWriteDownSeverity(levelReason);
    const report = await applyBondHolderWriteDowns(db, levelBonds, severity);
    result.perLevelReports.push(report);
    result.totalBondsCascaded += levelBonds.length;
    result.levels += 1;

    if (report.affectedCorpIds.length === 0) {
      result.insolventCorpIdsByLevel.push([]);
      break;
    }

    const corpRows = await loadCascadeCorporations(db, report.affectedCorpIds);

    const insolventIds: ObjectId[] = [];
    const level = result.levels;
    for (const corp of corpRows) {
      if (!isCorporationInsolvent({ liquidCapital: corp.liquidCapital ?? 0 })) continue;
      insolventIds.push(corp._id);
      const emit = () =>
        emitPerCorpCascadeNews({
          countryCode: input.countryCode,
          level,
          corpId: corp._id,
          corpName: corp.name,
          corpType: corp.type,
          corpCountryId: corp.countryId ?? "??",
        });
      await afterCommit(db, () =>
        input.deferNews ? deferAfterTurn("sovereignDefault.cascadeCorp", emit) : emit()
      );
    }
    result.insolventCorpIdsByLevel.push(insolventIds);
    result.totalCorpsInsolvent += insolventIds.length;

    if (insolventIds.length === 0 || result.levels >= maxDepth) break;

    levelBonds = await flagInsolventBonds(db, insolventIds, input.currentTurn);
    levelReason = "corp-default";
  }

  return result;
}

function loadCascadeCorporations(db: Db, ids: ObjectId[]) {
  return corporationsCollection(db)
    .find({ _id: { $in: ids } })
    .project<{
      _id: ObjectId;
      liquidCapital: number;
      name: string;
      type: string;
      countryId?: string;
    }>({ liquidCapital: 1, name: 1, type: 1, countryId: 1 })
    .toArray();
}

async function flagInsolventBonds(
  db: Db,
  insolventIds: ObjectId[],
  currentTurn: number
): Promise<Bond[]> {
  const activeCorpBonds = await bondsCollection(db)
    .find({
      corporationId: { $in: insolventIds },
      issuerType: { $ne: "sovereign" },
      defaulted: false,
      matured: false,
    })
    .toArray();
  const bondsByCorp = new Map<string, Bond[]>();
  for (const bond of activeCorpBonds) {
    const key = String(bond.corporationId);
    const group = bondsByCorp.get(key);
    if (group) group.push(bond);
    else bondsByCorp.set(key, [bond]);
  }
  const flags = { defaulted: true, defaultedAtTurn: currentTurn, marketPrice: 0 };
  const nextLevelBonds = insolventIds.flatMap((id) =>
    (bondsByCorp.get(String(id)) ?? []).map((bond) => ({ ...bond, ...flags }))
  );
  const flagOps: AnyBulkWriteOperation<Bond>[] = nextLevelBonds.map((bond) => ({
    updateOne: {
      filter: { _id: bond._id },
      update: { $set: { ...flags, updatedAt: new Date() } },
    },
  }));
  if (flagOps.length > 0) {
    await bondsCollection(db).bulkWrite(flagOps);
  }
  return nextLevelBonds;
}
