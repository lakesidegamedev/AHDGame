import {
  isNationalOmnibusBill,
  resolveOmnibusChamberPass,
  type OmnibusChamber,
} from "@/lib/appropriations/rules/amendments";
import type { Bill } from "@/lib/db/types";
import type { BillLifecycleConfig, ChamberVoteStage, ExecutiveActionStage } from "./types";

export interface OmnibusChamberTransitionOptions {
  overrideNextChamber?: OmnibusChamber;
  extraSet?: Record<string, unknown>;
  clearTargetVoteTrail?: boolean;
}

export type OmnibusPassPlan =
  | {
      kind: "executive";
      execStage: ExecutiveActionStage;
      extraFields: Record<string, unknown>;
    }
  | {
      kind: "enact";
      extraFields: Record<string, unknown>;
    }
  | {
      kind: "chamber";
      targetStage: ChamberVoteStage;
      options: OmnibusChamberTransitionOptions;
    };

export function chamberTransitionUnsetFields(
  voteField: "votes" | "otherChamberVotes",
  clearWhippedFrom?: boolean,
  clearTargetVoteTrail?: boolean
): Record<string, ""> | undefined {
  const unset: Record<string, ""> = {};
  if (clearWhippedFrom) unset.whippedFromVote = "";
  if (clearTargetVoteTrail) {
    if (voteField === "otherChamberVotes") {
      unset.otherChamberWhippedFromVote = "";
      unset.otherChamberVoteSnapshot = "";
    } else {
      unset.whippedFromVote = "";
      unset.voteSnapshot = "";
    }
  }
  return Object.keys(unset).length > 0 ? unset : undefined;
}

/**
 * Determine whether a passing national omnibus budget bill proceeds to executive
 * action / enactment or advances/bounces back to the other chamber for bicameral
 * reconciliation. Unicameral and lower-only legislatures return null so the engine
 * uses their normal single-chamber enactment or assent stage.
 */
export function planOmnibusChamberPass(
  config: BillLifecycleConfig,
  bill: Bill,
  now: Date
): OmnibusPassPlan | null {
  if (!isNationalOmnibusBill(bill)) {
    return null;
  }
  const otherStage = config.stages.find(
    (s): s is ChamberVoteStage => s.kind === "chamberVote" && s.status === "active_other"
  );
  if (!otherStage) {
    // Unicameral or lower-only voting legislature (UK, DE, CA, IE, CN, SE, etc.).
    return null;
  }
  const lowerChamberKey =
    bill.originChamber && bill.originChamber !== "joint" && bill.originChamber !== "cabinet"
      ? bill.originChamber
      : config.originChambers[0];
  const upperChamberKey =
    otherStage.chamberOnEnter?.({ ...bill, currentChamber: lowerChamberKey }) ??
    config.originChambers.find((c) => c !== lowerChamberKey && c !== "joint" && c !== "cabinet") ??
    null;
  if (!lowerChamberKey || !upperChamberKey) {
    return null;
  }
  const chamber = bill.currentChamber;
  if (chamber !== lowerChamberKey && chamber !== upperChamberKey) {
    return null;
  }

  const resolution = resolveOmnibusChamberPass({
    chamber,
    lowerChamberKey,
    upperChamberKey,
    amendmentRevision: bill.amendmentRevision,
    chamberApprovedRevision: bill.chamberApprovedRevision,
  });
  if (resolution.outcome === "enrolled") {
    const execStage = config.stages.find(
      (s): s is ExecutiveActionStage => s.kind === "executiveAction"
    );
    if (execStage && execStage.windowHours > 0 && !config.lordsRevisionFlavor) {
      return {
        kind: "executive",
        execStage,
        extraFields: { chamberApprovedRevision: resolution.updatedApprovedRevision },
      };
    }
    return {
      kind: "enact",
      extraFields: { chamberApprovedRevision: resolution.updatedApprovedRevision },
    };
  }
  const targetStage = config.stages.find(
    (s): s is ChamberVoteStage => s.kind === "chamberVote" && s.status === resolution.targetStatus
  );
  if (!targetStage) return null;
  return {
    kind: "chamber",
    targetStage,
    options: {
      overrideNextChamber: resolution.targetChamber,
      extraSet: {
        chamberApprovedRevision: resolution.updatedApprovedRevision,
        ...(resolution.isBounceBack
          ? {
              pingPongRound: (bill.pingPongRound ?? 0) + 1,
              lastChamberBounceAt: now,
            }
          : {}),
      },
      clearTargetVoteTrail: resolution.isBounceBack,
    },
  };
}
