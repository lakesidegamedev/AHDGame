import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { OperatorPermissions } from "@/lib/corporations/rules/operatorPolicy";
import type { NppCorpDecision } from "./corpDecisionTypes";
import type { NppCorpUpdateOp } from "./nppCashWrite";

/** A dry decision can propose only the two explicitly requested ask actions. */
export function buildAutopilotProposalOps(
  corp: Corporation,
  operator: OperatorPermissions,
  shadow: NppCorpDecision,
  turn: number
): NppCorpUpdateOp[] {
  if (!corp.autopilot || !corp.ceoId || !corp.userId) return [];
  const base: NppCorpUpdateOp["filter"] = {
    _id: corp._id,
    ceoId: corp.ceoId,
    userId: corp.userId,
    ceoVacant: { $ne: true },
    ceoType: { $ne: "npp" },
    suspended: { $ne: true },
    $and: [
      {
        $or: [
          { countryOwnerId: { $exists: false } },
          { countryOwnerId: { $type: "null" as const } },
        ],
      },
      { $or: [{ caretakerCeo: { $exists: false } }, { caretakerCeo: { $type: "null" as const } }] },
    ],
    isNationalized: { $ne: true },
    operatorPolicy: corp.operatorPolicy ?? { $exists: false },
    "autopilot.enabledTurn": corp.autopilot.enabledTurn,
    "autopilot.sessionId": corp.autopilot.sessionId ?? { $exists: false },
  };
  const owner = { ceoId: corp.ceoId.toString(), userId: corp.userId.toString(), issuedTurn: turn };
  const ops: NppCorpUpdateOp[] = [];
  const site = shadow.newSectors?.[0];
  if (
    operator.actions.found === "ask" &&
    !corp.autopilot.proposals?.found &&
    site &&
    typeof shadow.foundingCashLocal === "number" &&
    Number.isFinite(shadow.foundingCashLocal) &&
    shadow.foundingCashLocal > 0
  ) {
    ops.push({
      filter: {
        ...base,
        "operatorPolicy.actions.found": "ask",
        "autopilot.proposals.found": { $exists: false },
      },
      update: {
        $set: {
          "autopilot.proposals.found": {
            id: new ObjectId().toHexString(),
            kind: "found",
            ...owner,
            stateId: site.stateId,
            countryId: site.countryId,
            sectorType: site.sectorType,
            ...(site.strategyId ? { strategyId: site.strategyId } : {}),
            maxCostLocal: shadow.foundingCashLocal,
          },
        },
      },
    });
  }
  const rate = shadow.updates.dividendRate;
  if (
    operator.actions.dividends === "ask" &&
    !corp.autopilot.proposals?.dividends &&
    typeof rate === "number" &&
    Number.isFinite(rate) &&
    rate >= 0 &&
    rate <= 100
  ) {
    ops.push({
      filter: {
        ...base,
        "operatorPolicy.actions.dividends": "ask",
        "autopilot.proposals.dividends": { $exists: false },
      },
      update: {
        $set: {
          "autopilot.proposals.dividends": {
            id: new ObjectId().toHexString(),
            kind: "dividends",
            ...owner,
            fromRate: corp.dividendRate ?? 0,
            lastChangeMs: corp.lastDividendChange
              ? new Date(corp.lastDividendChange).getTime()
              : null,
            rate,
          },
        },
      },
    });
  }
  return ops;
}
