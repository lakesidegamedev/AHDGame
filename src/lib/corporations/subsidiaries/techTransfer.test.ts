import { describe, expect, it } from "vitest";
import {
  parentClearedTechDecades,
  techTransferDecadeCommitments,
  techTransferFrontierResearch,
  techTransferMinimumAnchor,
  techTransferStrengthGrants,
  transferableTechNodes,
} from "./techTransfer";
import { autoGrantedNodeIds, getTreeForType } from "@/lib/techTree/rules/selectors";
import type { TechTreeNode } from "@/lib/constants/techTree/nodes";

const YEAR = 1991;
const technologyTree = getTreeForType("technology");
const generic1989 = technologyTree.find(
  (node) => node.decadeId === "1989" && node.lane === "generic"
)!;
const sector1989 = technologyTree.find(
  (node) => node.decadeId === "1989" && node.lane === "sector"
)!;

function fakeNode(overrides: Partial<TechTreeNode>): TechTreeNode {
  return {
    id: "corp-1989-1",
    decadeId: "1989",
    lane: "generic",
    slot: 1,
    name: "Node",
    description: "",
    cost: 2,
    effects: [],
    ...overrides,
  };
}

describe("transferableTechNodes", () => {
  it("returns researched parent nodes without the free passed-decade baseline", () => {
    const parent = {
      type: "technology" as const,
      unlockedTechNodeIds: [
        ...autoGrantedNodeIds("technology", YEAR),
        generic1989.id,
        sector1989.id,
      ],
    };
    const nodes = transferableTechNodes(parent, "technology", YEAR);
    expect(nodes.map((node) => node.id).sort()).toEqual([generic1989.id, sector1989.id].sort());
  });

  it("only offers generic-lane nodes to a subsidiary of a different sector type", () => {
    const parent = {
      type: "technology" as const,
      unlockedTechNodeIds: [
        ...autoGrantedNodeIds("technology", YEAR),
        generic1989.id,
        sector1989.id,
      ],
    };
    const nodes = transferableTechNodes(parent, "energy", YEAR);
    expect(nodes.map((node) => node.id)).toEqual([generic1989.id]);
  });

  it("returns nothing when the parent owns nothing", () => {
    expect(transferableTechNodes({ type: "technology" }, "technology", YEAR)).toEqual([]);
  });
});

describe("techTransferMinimumAnchor", () => {
  it("values each node at the standard research-cost rate", () => {
    expect(techTransferMinimumAnchor([generic1989, sector1989])).toBe(
      (generic1989.cost + sector1989.cost) * 45_000
    );
  });

  it("is zero for no nodes", () => {
    expect(techTransferMinimumAnchor([])).toBe(0);
  });
});

describe("techTransferStrengthGrants", () => {
  it("sums the one-time strength grants of the moved nodes", () => {
    const nodes = [
      fakeNode({ effects: [{ kind: "marketingStrength", flat: 12 }] }),
      fakeNode({ id: "corp-1989-2", effects: [{ kind: "logisticsStrength", flat: 7 }] }),
    ];
    expect(techTransferStrengthGrants(nodes)).toEqual({
      marketingStrength: 12,
      logisticsStrength: 7,
    });
  });
});

describe("techTransferFrontierResearch", () => {
  it("moves frontier research points only for frontier decades", () => {
    const frontier = fakeNode({ id: "corp-2039-1", decadeId: "2039", cost: 8 });
    const legacy = fakeNode({ id: "corp-1989-1", decadeId: "1989", cost: 8 });
    expect(techTransferFrontierResearch([frontier, legacy])).toBe(8);
  });
});

describe("techTransferDecadeCommitments", () => {
  it("carries the parent's lane and chosen turn for each transferred decade", () => {
    const parent = {
      type: "technology" as const,
      techDecadeLane: { "1989": "sector" as const },
      techDecadeChosenTurn: { "1989": 950 },
    };
    const result = techTransferDecadeCommitments(parent, [sector1989], 1000);
    expect(result.lanes).toEqual({ "1989": "sector" });
    expect(result.chosenTurns).toEqual({ "1989": 950 });
  });

  it("falls back to the node lane and current turn without parent stamps", () => {
    const parent = { type: "technology" as const };
    const result = techTransferDecadeCommitments(parent, [generic1989], 1000);
    expect(result.lanes).toEqual({ "1989": "generic" });
    expect(result.chosenTurns).toEqual({ "1989": 1000 });
  });
});

describe("parentClearedTechDecades", () => {
  it("clears a decade the parent keeps no node in after the transfer", () => {
    const parent = {
      type: "technology" as const,
      unlockedTechNodeIds: [generic1989.id, ...autoGrantedNodeIds("technology", YEAR)],
      techDecadeLane: { "1989": "generic" as const },
    };
    expect(parentClearedTechDecades(parent, [generic1989.id])).toEqual(["1989"]);
  });

  it("keeps the decade commitment while the parent still owns a node there", () => {
    const parent = {
      type: "technology" as const,
      unlockedTechNodeIds: [generic1989.id, sector1989.id],
      techDecadeLane: { "1989": "generic" as const },
    };
    expect(parentClearedTechDecades(parent, [generic1989.id])).toEqual([]);
  });
});
