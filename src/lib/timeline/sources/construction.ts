import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { manufacturingProductProjectsV2Collection } from "@/lib/db/repositories/manufacturingProductProjectsV2";
import type { ManufacturingProductProject } from "@/lib/products/manufacturingProject";
import { buildTimelineMilestoneLabel } from "../rules/timelineRules";
import type { TimelineContext, TimelineItem } from "../types";

export async function loadConstructionTimelineItems(ctx: TimelineContext): Promise<TimelineItem[]> {
  if (ctx.ceoCorporations.length === 0) return [];

  const ceoCorpIds = ctx.ceoCorporations.map((c) => c._id);
  const ceoCorpIdStrs = ceoCorpIds.map((id) => id.toString());
  const corpById = new Map(ctx.ceoCorporations.map((c) => [c._id.toString(), c]));

  const [sectorsWithBuilds, productProjects] = await Promise.all([
    corporateSectorsCollection(ctx.db)
      .find(
        { corporationId: { $in: ceoCorpIds }, "buildQueue.0": { $exists: true } },
        {
          projection: {
            corporationId: 1,
            sectorType: 1,
            countryId: 1,
            stateId: 1,
            buildQueue: 1,
          },
        }
      )
      .limit(40)
      .toArray(),
    manufacturingProductProjectsV2Collection<ManufacturingProductProject>(ctx.db)
      .find(
        { activeCorporationId: { $in: ceoCorpIdStrs } },
        {
          projection: {
            _id: 1,
            corporationId: 1,
            kindId: 1,
            stage: 1,
            startedTurn: 1,
            elapsedDevelopmentTurns: 1,
            developmentPaidAnchor: 1,
            paidThresholdAnchor: 1,
            developmentCompletedTurn: 1,
          },
        }
      )
      .limit(20)
      .toArray(),
  ]);

  const items: TimelineItem[] = [];

  for (const sector of sectorsWithBuilds) {
    const corp = corpById.get(sector.corporationId.toString());
    if (!corp) continue;

    const queue = sector.buildQueue ?? [];
    for (let index = 0; index < queue.length; index += 1) {
      const order = queue[index];
      const isMaterial = order.capexMode === "material_v1";
      const delivered = Math.max(0, order.unitsDelivered ?? 0);
      const total = Math.max(1, order.unitsOrdered);
      const stalled = Boolean(order.awaitingFunding);
      const timingKind = stalled ? "waiting_market" : "estimated_finish";
      const corpPath = corp.sequentialId ?? corp._id.toString();

      items.push({
        id: `build:${sector._id.toString()}:${order.startTurn}:${index}`,
        category: "construction",
        role: "corporation",
        ownerLabel: corp.name,
        corporationId: corp._id.toString(),
        corporationName: corp.name,
        title: `${corp.name}: ${sector.sectorType} build (${sector.countryId} ${sector.stateId})`,
        subtitle: order.acceleratedFromTurn
          ? `Accelerated from turn ${order.acceleratedFromTurn}`
          : isMaterial
            ? "Physical BOM delivery build"
            : "Scheduled plant construction",
        status: stalled ? "stalled" : "in_progress",
        actionRequired: stalled,
        timingKind,
        milestoneLabel: stalled
          ? "Waiting for construction escrow or BOM supply"
          : buildTimelineMilestoneLabel("estimated_finish", order.onlineTurn),
        dueTurn: stalled ? null : order.onlineTurn,
        dueAt: null,
        progress: isMaterial
          ? {
              completed: Math.round(delivered),
              total: Math.round(total),
              unit: "units",
              summary: `${Math.round(delivered)} / ${Math.round(total)} capacity delivered`,
            }
          : null,
        warningNote: stalled
          ? "Construction escrow short for BOM deliveries"
          : order.bottleneckCommodity
            ? `BOM bottleneck: ${order.bottleneckCommodity}`
            : null,
        href: `/corporation/${corpPath}/sector/${sector._id.toString()}`,
      });
    }
  }

  for (const project of productProjects) {
    const corp = corpById.get(project.corporationId);
    if (!corp) continue;
    const corpPath = corp.sequentialId ?? corp._id.toString();
    const isCompleted =
      (project.stage === "launch" || project.stage === "growth" || project.stage === "mature") &&
      project.developmentCompletedTurn != null;
    const paid = Math.round(project.developmentPaidAnchor ?? 0);
    const threshold = Math.max(1, Math.round(project.paidThresholdAnchor ?? 1));

    items.push({
      id: `product:${project._id}`,
      category: "construction",
      role: "corporation",
      ownerLabel: corp.name,
      corporationId: corp._id.toString(),
      corporationName: corp.name,
      title: `${corp.name}: ${project.kindId} product launch`,
      subtitle: `Stage: ${project.stage}`,
      status: isCompleted ? "completed" : "in_progress",
      actionRequired: false,
      timingKind: isCompleted ? "completed_turn" : "estimated_finish",
      milestoneLabel: isCompleted
        ? buildTimelineMilestoneLabel("completed_turn", project.developmentCompletedTurn ?? null)
        : `Development turn ${project.elapsedDevelopmentTurns ?? 0}`,
      dueTurn: isCompleted ? (project.developmentCompletedTurn ?? null) : null,
      dueAt: null,
      completedTurn: isCompleted ? project.developmentCompletedTurn : null,
      progress: {
        completed: Math.min(paid, threshold),
        total: threshold,
        unit: "anchor",
        summary: `${Math.min(100, Math.round((paid / threshold) * 100))}% R&D funded`,
      },
      href: `/corporation/${corpPath}`,
    });
  }

  return items;
}
