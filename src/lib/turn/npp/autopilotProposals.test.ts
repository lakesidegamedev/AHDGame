import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { NppCorpDecision } from "./corpDecisionTypes";
import { resolveOperatorPermissions } from "@/lib/corporations/rules/operatorPolicy";
import { buildAutopilotProposalOps } from "./autopilotProposals";

const corp = {
  _id: new ObjectId(),
  ceoId: new ObjectId(),
  userId: new ObjectId(),
  ceoType: "character",
  countryId: "US",
  dividendRate: 5,
  autopilot: { enabledTurn: 1 },
  operatorPolicy: { setTurn: 1, actions: { found: "ask", dividends: "ask" } },
} as unknown as Corporation;
const shadow = {
  corpId: corp._id,
  updates: { dividendRate: 10 },
  liquidCapitalDelta: -50,
  cashFloorLocal: 0,
  sectorUpdates: [],
  foundingCashLocal: 50,
  newSectors: [
    { stateId: "NY", countryId: "US", sectorType: "energy", revenue: 10, profitMargin: 20 },
  ],
} as NppCorpDecision;
const permissions = resolveOperatorPermissions(
  { autopilot: true, caretaker: false, ownedByParent: false },
  corp.operatorPolicy
);

describe("autopilot proposals", () => {
  it("creates separate CEO-pinned proposals without cash or sector writes", () => {
    const ops = buildAutopilotProposalOps(corp, permissions, shadow, 10);
    expect(ops).toHaveLength(2);
    expect(ops[0].filter).toMatchObject({
      _id: corp._id,
      ceoId: corp.ceoId,
      "operatorPolicy.actions.found": "ask",
      "autopilot.proposals.found": { $exists: false },
    });
    expect(ops[0].update.$set?.["autopilot.proposals.found"]).toMatchObject({
      kind: "found",
      stateId: "NY",
      countryId: "US",
      sectorType: "energy",
      maxCostLocal: 50,
    });
    expect(ops[1].update.$set?.["autopilot.proposals.dividends"]).toMatchObject({
      kind: "dividends",
      fromRate: 5,
      rate: 10,
    });
    expect(ops.every((op) => !op.update.$inc)).toBe(true);
  });
  it("preserves allow and never behavior and does not replace an existing proposal", () => {
    const automatic = resolveOperatorPermissions(
      { autopilot: true, caretaker: false, ownedByParent: false },
      undefined
    );
    expect(buildAutopilotProposalOps(corp, automatic, shadow, 10)).toEqual([]);
    const forbidden = resolveOperatorPermissions(
      { autopilot: true, caretaker: false, ownedByParent: false },
      { setTurn: 1, actions: { found: "never", dividends: "never" } }
    );
    expect(buildAutopilotProposalOps(corp, forbidden, shadow, 10)).toEqual([]);
    const withPending = {
      ...corp,
      autopilot: {
        enabledTurn: 1,
        proposals: {
          found: {
            id: "old",
            kind: "found",
            issuedTurn: 1,
            ceoId: "x",
            userId: "y",
            stateId: "NY",
            countryId: "US",
            sectorType: "energy",
            maxCostLocal: 50,
          },
        },
      },
    } as Corporation;
    expect(buildAutopilotProposalOps(withPending, permissions, shadow, 10)).toHaveLength(1);
  });
});
