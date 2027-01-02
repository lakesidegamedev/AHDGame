/**
 * Once per turn: Competition Act breakup cases (levels 3 and 4).
 *
 * A group whose share of a national industry reaches the country's breakup
 * threshold gets a case, decided by the competition authority within
 * BREAKUP_CASE_TURNS. On decision or deadline, share is remeasured: below
 * threshold the case is dismissed; otherwise (unless the authority dismissed it)
 * the group receives a divestiture order, the same obligation a remedied merger
 * carries, so the existing merger sweep discharges it and fines overdue groups.
 *
 * Uses control rows, industry rows and law levels already built by the
 * compliance pass; reads the authority only for new cases.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import type { CorporationType } from "@/lib/constants/corporations";
import type { PendingDivestiture } from "@/lib/db/types/mergerReview";
import {
  BREAKUP_CASE_TURNS,
  BREAKUP_MIN_TURN,
  findDominantGroups,
  type ControlRow,
  type CrossHoldingRow,
  type DominantGroup,
  type IndustryRow,
} from "@/lib/mechanicalLaws/enforcementRules";
import type { MechanicalLawLevel } from "@/lib/mechanicalLaws/rules";
import { MERGER_REMEDY_TURNS, thresholdForLevel } from "@/lib/corporations/mergerReview/constants";
import { resolveMergerAuthority } from "@/lib/corporations/mergerReview/authority";
import { fireBreakupOrderPulse } from "@/lib/corporations/sentimentEvents";
import type { NotificationInput } from "@/lib/notifications";
import { newScandal } from "@/lib/corporations/board/scandals";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/**
 * Minimum percentage-point increase above a dismissed case's recorded share
 * required to reopen a breakup case in the same country and industry (unless
 * the country's statutory breakup threshold itself was tightened).
 */
export const DISMISSAL_REOPEN_SHARE_DELTA = 5;

export interface BreakupResult {
  opened: number;
  ordered: number;
  dismissed: number;
}

function compareDominantCandidates(a: DominantGroup, b: DominantGroup): number {
  const excessDiff = b.sharePercent - b.thresholdPercent - (a.sharePercent - a.thresholdPercent);
  if (excessDiff !== 0) return excessDiff;
  const shareDiff = b.sharePercent - a.sharePercent;
  if (shareDiff !== 0) return shareDiff;
  const countryDiff = a.countryId.localeCompare(b.countryId);
  if (countryDiff !== 0) return countryDiff;
  return a.sectorType.localeCompare(b.sectorType);
}

function blockedByRecentDismissal(root: Corporation, candidate: DominantGroup): boolean {
  const dismissal = root.antitrustCaseDismissal;
  if (!dismissal) return false;
  if (
    dismissal.countryId !== candidate.countryId ||
    dismissal.sectorType !== candidate.sectorType
  ) {
    return false;
  }
  const thresholdTightened = candidate.thresholdPercent < dismissal.thresholdPercent;
  const shareIncreased =
    candidate.sharePercent >= dismissal.sharePercent + DISMISSAL_REOPEN_SHARE_DELTA;
  return !thresholdTightened && !shareIncreased;
}

export async function processBreakupCases(
  db: Db,
  args: {
    corporations: readonly Corporation[];
    rows: readonly ControlRow[];
    industry: readonly IndustryRow[];
    crossHoldings?: readonly CrossHoldingRow[];
    competitionLevelByCountry: ReadonlyMap<string, MechanicalLawLevel>;
    turn: number;
    currentYear: number | null;
    notices: NotificationInput[];
  }
): Promise<BreakupResult> {
  const result: BreakupResult = { opened: 0, ordered: 0, dismissed: 0 };
  const { corporations, turn, notices } = args;
  const dominant = findDominantGroups({
    rows: args.rows,
    industry: args.industry,
    crossHoldings: args.crossHoldings,
    competitionLevelByCountry: args.competitionLevelByCountry,
    thresholdForCompetitionLevel: (level) => thresholdForLevel(level),
  });
  const dominantByKey = new Map(
    dominant.map((d) => [`${d.rootId}|${d.countryId}|${d.sectorType}`, d])
  );
  const corpById = new Map(corporations.map((c) => [c._id.toString(), c]));
  const ops: AnyBulkWriteOperation<Corporation>[] = [];
  const orderedCorpIds: string[] = [];
  const notifyOwner = (corp: Corporation, title: string, message: string) => {
    if (corp.userId) {
      notices.push({
        userId: corp.userId,
        type: "merger_review_decided",
        title,
        message,
        metadata: { corporationId: corp._id.toHexString() },
      });
    }
  };

  // Resolve open cases whose deadline passed or that the authority decided.
  for (const corp of corporations) {
    const open = corp.antitrustCase;
    if (!open) continue;
    if (!open.decision && turn < open.decideByTurn) continue;
    const currentDominant = dominantByKey.get(
      `${corp._id.toString()}|${open.countryId}|${open.sectorType}`
    );
    const stillDominant = currentDominant != null;
    if (!stillDominant || open.decision === "dismiss") {
      if (stillDominant && open.decision === "dismiss") {
        const dismissal = {
          countryId: open.countryId,
          sectorType: open.sectorType,
          sharePercent:
            Math.round(Math.max(open.sharePercent, currentDominant.sharePercent) * 10) / 10,
          thresholdPercent: open.thresholdPercent,
          dismissedTurn: turn,
        };
        ops.push({
          updateOne: {
            filter: { _id: corp._id },
            update: {
              $unset: { antitrustCase: "" },
              $set: { antitrustCaseDismissal: dismissal },
            },
          },
        });
        corp.antitrustCaseDismissal = dismissal;
      } else {
        ops.push({
          updateOne: { filter: { _id: corp._id }, update: { $unset: { antitrustCase: "" } } },
        });
      }
      delete corp.antitrustCase;
      result.dismissed++;
      notifyOwner(
        corp,
        "Competition case closed",
        `The competition authority closed its case against ${corp.name} in ${open.countryId} with no order.`
      );
      continue;
    }
    const obligation: PendingDivestiture = {
      reviewId: new ObjectId(),
      sectorType: open.sectorType as CorporationType,
      dueTurn: turn + MERGER_REMEDY_TURNS,
      thresholdPercent: open.thresholdPercent,
      countryId: open.countryId,
    };
    const scandal = newScandal(turn);
    ops.push({
      updateOne: {
        filter: { _id: corp._id },
        update: {
          $inc: scandal.$inc,
          $set: { pendingDivestiture: obligation, ...scandal.$set },
          $unset: { antitrustCase: "" },
        },
      },
    });
    corp.pendingDivestiture = obligation;
    delete corp.antitrustCase;
    result.ordered++;
    orderedCorpIds.push(corp._id.toString());
    notifyOwner(
      corp,
      "Breakup ordered",
      `The competition authority ordered ${corp.name}'s group to bring its share of the ${open.sectorType} industry in ${open.countryId} below ${open.thresholdPercent}% by turn ${obligation.dueTurn}. Until then it may not make new acquisitions, and once overdue it is fined each turn.`
    );
  }

  // Open at most one new case per dominant group with no case or order already
  // running. When a group qualifies in multiple countries/industries in the
  // same turn, pick one case deterministically before resolving authorities,
  // writing, or notifying.
  // Skip opening new breakup cases during the early-game grace period while
  // markets are still filling out; existing open cases still resolve above.
  const bestByRoot = new Map<string, DominantGroup>();
  if (turn >= BREAKUP_MIN_TURN) {
    for (const d of dominant) {
      const root = corpById.get(d.rootId);
      if (!root || root.antitrustCase || root.pendingDivestiture || root.countryOwnerId != null) {
        continue;
      }
      if (blockedByRecentDismissal(root, d)) continue;
      const prev = bestByRoot.get(d.rootId);
      if (!prev || compareDominantCandidates(d, prev) < 0) {
        bestByRoot.set(d.rootId, d);
      }
    }
  }
  const newCases = [...bestByRoot.values()];
  const authorityByCountry = new Map<string, Awaited<ReturnType<typeof resolveMergerAuthority>>>();
  for (const countryId of new Set(newCases.map((d) => d.countryId))) {
    authorityByCountry.set(
      countryId,
      await resolveMergerAuthority(db, countryId, args.currentYear)
    );
  }
  for (const d of newCases) {
    const root = corpById.get(d.rootId)!;
    const antitrustCase = {
      countryId: d.countryId,
      sectorType: d.sectorType,
      sharePercent: Math.round(d.sharePercent * 10) / 10,
      thresholdPercent: d.thresholdPercent,
      openedTurn: turn,
      decideByTurn: turn + BREAKUP_CASE_TURNS,
    };
    ops.push({
      updateOne: {
        filter: { _id: root._id },
        update: {
          $set: { antitrustCase },
          $unset: { antitrustCaseDismissal: "" },
        },
      },
    });
    root.antitrustCase = antitrustCase;
    delete root.antitrustCaseDismissal;
    result.opened++;
    notifyOwner(
      root,
      "Competition case opened",
      `${root.name}'s group holds ${antitrustCase.sharePercent}% of the ${d.sectorType} industry in ${d.countryId}, above the ${d.thresholdPercent}% the Competition Act allows. The competition authority decides by turn ${antitrustCase.decideByTurn} whether to order a breakup.`
    );
    const authority = authorityByCountry.get(d.countryId);
    if (authority?.holderUserId) {
      notices.push({
        userId: authority.holderUserId,
        type: "merger_review_opened",
        title: "Breakup case to decide",
        message: `${root.name}'s group holds ${antitrustCase.sharePercent}% of the ${d.sectorType} industry. As ${authority.seatName} you may order a breakup or dismiss the case by turn ${antitrustCase.decideByTurn}; otherwise it follows the measured share.`,
        metadata: { corporationId: root._id.toHexString() },
      });
    }
  }

  if (ops.length > 0) await corporationsCollection(db).bulkWrite(ops);
  for (const corpId of orderedCorpIds) await fireBreakupOrderPulse(db, corpId);
  return result;
}
