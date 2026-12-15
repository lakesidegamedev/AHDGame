import { ObjectId, type Db } from "mongodb";
import { AID_MAX_PCT_GDP, AID_DEFAULT_PCT_GDP } from "@/lib/constants/crises";
import { crisisInteractionsCollection } from "@/lib/db/repositories/crisisInteractions";
import type { Crisis, CrisisDecisionNode, CrisisInteraction } from "@/lib/db/types/crisis";

export async function createCrisisInteraction(
  db: Db,
  crisis: Crisis
): Promise<CrisisInteraction | null> {
  if (!crisis.interactionDefinition) return null;

  // Multiple entry points can activate the same crisis.
  const existing = await crisisInteractionsCollection(db).findOne({ crisisId: crisis._id });
  if (existing) return existing;

  // Clone the shared template before preparing aid nodes for the contribution slider.
  const workingTree = JSON.parse(
    JSON.stringify(crisis.interactionDefinition.decisionTree)
  ) as CrisisDecisionNode[];
  for (const node of workingTree) {
    if (node.type === "choice" && node.options?.some((o) => o.optionId === "aid_contribute")) {
      node.type = "aid";
      node.requiredRoles = ["headOfState"];
      node.aidMaxPctGdp = AID_MAX_PCT_GDP;
      node.aidDefaultPctGdp = AID_DEFAULT_PCT_GDP;

      // Decline and auto-resolution both use the first option.
      const skipIdx = node.options!.findIndex((o) => o.optionId === "aid_skip");
      if (skipIdx > 0) {
        const [skipOption] = node.options!.splice(skipIdx, 1);
        node.options!.unshift(skipOption);
      } else if (skipIdx === -1) {
        const fallbackIdx = node.options!.findIndex((o) => o.optionId !== "aid_contribute");
        if (fallbackIdx > 0) {
          const [fallbackOption] = node.options!.splice(fallbackIdx, 1);
          node.options!.unshift(fallbackOption);
        }
      }
    }
  }

  const now = new Date();
  const firstNode = workingTree[0];
  const deadline = firstNode?.timeLimitMinutes
    ? new Date(now.getTime() + firstNode.timeLimitMinutes * 60_000)
    : null;

  const interaction: CrisisInteraction = {
    _id: new ObjectId(),
    crisisId: crisis._id,
    decisionTree: workingTree,
    currentNodeId: firstNode?.nodeId ?? null,
    collectiveTarget: firstNode?.collectiveTarget ?? null,
    collectiveCurrent: 0,
    contributors: [],
    decisionDeadline: deadline,
    autoResolveOnExpiry: crisis.interactionDefinition.autoResolveOnExpiry,
    resolvedAt: null,
    resolutionPath: [],
    resolutionOutcome: null,
    createdAt: now,
    updatedAt: now,
  };

  await crisisInteractionsCollection(db).insertOne(interaction);
  return interaction;
}
