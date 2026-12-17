/**
 * Pure computation and storage of national industry concentration snapshots
 * (direct HHI, cross-ownership MHHI, top-1 / top-3 shares) so players and
 * competition authorities can track concentration over time.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { industryConcentrationHistoryCollection } from "@/lib/db/repositories/industryConcentrationHistory";
import {
  controlGroups,
  type ControlRow,
  type CrossHoldingRow,
  type IndustryRow,
} from "./enforcementRules";
import { CROSS_OWNERSHIP_ATTRIBUTION_MIN_PERCENT } from "./rules";

export const INDUSTRY_CONCENTRATION_HISTORY = "industryConcentrationHistory";

/** Snapshot cadence in turns (every 6 turns = 4 times per game day). */
export const CONCENTRATION_SNAPSHOT_INTERVAL_TURNS = 6;

export interface IndustryConcentrationSnapshot {
  turn: number;
  countryId: string;
  sectorType: string;
  /** Direct control-group HHI (0..10000). */
  hhi: number;
  /** Cross-ownership weighted Modified HHI including >=20% corporate stakes (0..10000). */
  mhhi: number;
  top1SharePct: number;
  top3SharePct: number;
  topGroupRootId: string;
  groupCount: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Compute per-(country, sector) concentration metrics from the turn's
 * in-memory control graph, industry revenues, and non-controlling cross-holdings.
 */
export function computeConcentrationSnapshots(input: {
  rows: readonly ControlRow[];
  industry: readonly IndustryRow[];
  crossHoldings?: readonly CrossHoldingRow[];
  turn: number;
}): IndustryConcentrationSnapshot[] {
  const { rootByCorpId } = controlGroups(input.rows);
  const byCell = new Map<string, Map<string, number>>();
  for (const row of input.industry) {
    if (!(row.revenue > 0)) continue;
    const cell = `${row.countryId}|${row.sectorType}`;
    const rootId = rootByCorpId.get(row.corpId) ?? row.corpId;
    let perRoot = byCell.get(cell);
    if (!perRoot) {
      perRoot = new Map<string, number>();
      byCell.set(cell, perRoot);
    }
    perRoot.set(rootId, (perRoot.get(rootId) ?? 0) + row.revenue);
  }

  // Collapse cross-holdings to (holderRoot, targetRoot) -> pct (0..100)
  const stakeByRootPair = new Map<string, number>();
  for (const ch of input.crossHoldings ?? []) {
    if (!(ch.pct >= CROSS_OWNERSHIP_ATTRIBUTION_MIN_PERCENT) || ch.pct > 50) continue;
    const holderRoot = rootByCorpId.get(ch.holderCorpId) ?? ch.holderCorpId;
    const targetRoot = rootByCorpId.get(ch.targetCorpId) ?? ch.targetCorpId;
    if (holderRoot === targetRoot) continue;
    const pairKey = `${holderRoot}|${targetRoot}`;
    stakeByRootPair.set(pairKey, Math.min(100, (stakeByRootPair.get(pairKey) ?? 0) + ch.pct));
  }

  // Only a holder, a target or two targets of one holder can add overlap.
  // Keep the original pair keys and cap before indexing the combined stakes.
  const linked = new Set<string>();
  const ownersByTarget = new Map<string, { parentRoot: string; pct: number }[]>();
  let simpleIds = true;
  for (const [key, pct] of stakeByRootPair) {
    const [parentRoot, targetRoot, extra] = key.split("|");
    if (extra !== undefined) simpleIds = false;
    linked.add(parentRoot);
    linked.add(targetRoot);
    let owners = ownersByTarget.get(targetRoot);
    if (!owners) ownersByTarget.set(targetRoot, (owners = []));
    owners.push({ parentRoot, pct });
  }

  const snapshots: IndustryConcentrationSnapshot[] = [];
  for (const [cell, perRoot] of byCell) {
    const [countryId, sectorType] = cell.split("|");
    let cellTotal = 0;
    for (const rev of perRoot.values()) cellTotal += rev;
    if (!(cellTotal > 0)) continue;

    const shares = [...perRoot.entries()]
      .map(([rootId, rev]) => ({ rootId, sharePct: (rev / cellTotal) * 100 }))
      .sort((a, b) => b.sharePct - a.sharePct || (a.rootId < b.rootId ? -1 : 1));

    let hhi = 0;
    for (const s of shares) hhi += s.sharePct * s.sharePct;

    // Cross-ownership MHHI delta for pairs of groups operating in this cell
    let mhhiDelta = 0;
    // Filtering the sorted shares keeps the original addition order. A
    // legacy ID containing the pair delimiter requires the full pair scan.
    const candidates = simpleIds ? shares.filter((s) => linked.has(s.rootId)) : shares;
    for (let i = 0; i < candidates.length; i++) {
      const a = candidates[i];
      if (a.sharePct < 0.05) continue;
      const owners = ownersByTarget.get(a.rootId);
      for (let j = i + 1; j < candidates.length; j++) {
        const b = candidates[j];
        if (b.sharePct < 0.05) continue;
        const directAB = stakeByRootPair.get(`${a.rootId}|${b.rootId}`) ?? 0;
        const directBA = stakeByRootPair.get(`${b.rootId}|${a.rootId}`) ?? 0;
        let overlap = Math.max(directAB, directBA) / 100;
        // Common corporate owner P holding stakes in both A and B
        for (const { parentRoot, pct: pctA } of owners ?? []) {
          const pctB = stakeByRootPair.get(`${parentRoot}|${b.rootId}`);
          if (pctB) {
            const commonWeight = Math.sqrt((pctA / 100) * (pctB / 100));
            if (commonWeight > overlap) overlap = commonWeight;
          }
        }
        if (overlap > 0) {
          mhhiDelta += 2 * a.sharePct * b.sharePct * Math.min(1, overlap);
        }
      }
    }

    const top1SharePct = round1(shares[0]?.sharePct ?? 0);
    const top3SharePct = round1(shares.slice(0, 3).reduce((acc, s) => acc + s.sharePct, 0));
    snapshots.push({
      turn: input.turn,
      countryId,
      sectorType,
      hhi: Math.min(10000, Math.round(hhi)),
      mhhi: Math.min(10000, Math.round(hhi + mhhiDelta)),
      top1SharePct,
      top3SharePct,
      topGroupRootId: shares[0]?.rootId ?? "",
      groupCount: shares.length,
    });
  }

  snapshots.sort((a, b) =>
    a.countryId === b.countryId
      ? a.sectorType < b.sectorType
        ? -1
        : 1
      : a.countryId < b.countryId
        ? -1
        : 1
  );
  return snapshots;
}

/** Idempotently persist a turn's concentration snapshots into MongoDB. */
export async function recordConcentrationSnapshots(
  db: Db,
  snapshots: readonly IndustryConcentrationSnapshot[]
): Promise<number> {
  if (snapshots.length === 0) return 0;
  const ops: AnyBulkWriteOperation<IndustryConcentrationSnapshot>[] = snapshots.map((doc) => ({
    updateOne: {
      filter: { turn: doc.turn, countryId: doc.countryId, sectorType: doc.sectorType },
      update: { $set: doc },
      upsert: true,
    },
  }));
  await industryConcentrationHistoryCollection<IndustryConcentrationSnapshot>(db).bulkWrite(ops);
  return snapshots.length;
}
