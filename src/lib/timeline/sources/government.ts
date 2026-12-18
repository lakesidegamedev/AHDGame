import { infraProjectsCollection } from "@/lib/db/repositories/infraProjects";
import { ministerialOrdersCollection } from "@/lib/db/repositories/ministerialOrders";
import {
  buildTimelineMilestoneLabel,
  estimateInfraProjectFinishTurn,
} from "../rules/timelineRules";
import type { TimelineContext, TimelineItem } from "../types";

export async function loadGovernmentTimelineItems(ctx: TimelineContext): Promise<TimelineItem[]> {
  if (ctx.cabinetOffices.length === 0) return [];

  const countryIds = [...new Set(ctx.cabinetOffices.map((o) => o.countryId))];
  const officeByCountryAndPos = new Map(
    ctx.cabinetOffices.map((o) => [`${o.countryId}:${o.positionId}`, o])
  );

  const [infraRows, orderRows] = await Promise.all([
    infraProjectsCollection(ctx.db)
      .find(
        {
          countryId: { $in: countryIds },
          $or: [
            { status: "construction" },
            { status: "operational", completedTurn: { $gte: Math.max(0, ctx.currentTurn - 12) } },
          ],
        },
        {
          projection: {
            countryId: 1,
            positionId: 1,
            name: 1,
            status: 1,
            progress: 1,
            buildDuration: 1,
            fundingLevel: 1,
            completedTurn: 1,
          },
        }
      )
      .limit(30)
      .toArray(),
    ministerialOrdersCollection(ctx.db)
      .find(
        { countryId: { $in: countryIds }, active: true },
        {
          projection: {
            countryId: 1,
            positionId: 1,
            orderName: 1,
            expiresTurn: 1,
          },
        }
      )
      .limit(30)
      .toArray(),
  ]);

  const items: TimelineItem[] = [];

  for (const project of infraRows) {
    if (!officeByCountryAndPos.has(`${project.countryId}:${project.positionId}`)) continue;
    const completed = project.status === "operational";
    const estTurn = completed
      ? (project.completedTurn ?? null)
      : estimateInfraProjectFinishTurn({
          progress: project.progress,
          buildDuration: project.buildDuration,
          fundingLevel: project.fundingLevel,
          currentTurn: ctx.currentTurn,
        });

    items.push({
      id: `infra:${project._id.toString()}`,
      category: "government",
      role: "office",
      ownerLabel: `${project.countryId} ${project.positionId}`,
      title: project.name,
      subtitle: completed ? "Infrastructure operational" : `Funding: ${project.fundingLevel}`,
      status: completed ? "completed" : "in_progress",
      actionRequired: false,
      timingKind: completed ? "completed_turn" : "estimated_finish",
      milestoneLabel: buildTimelineMilestoneLabel(
        completed ? "completed_turn" : "estimated_finish",
        estTurn
      ),
      dueTurn: estTurn,
      dueAt: null,
      completedTurn: completed ? (project.completedTurn ?? null) : null,
      progress: {
        completed: Math.min(project.progress, project.buildDuration),
        total: project.buildDuration,
        unit: "turns",
        summary: `${project.progress} / ${project.buildDuration} progress`,
      },
      href: `/country/${project.countryId.toLowerCase()}/executive`,
    });
  }

  for (const order of orderRows) {
    if (!officeByCountryAndPos.has(`${order.countryId}:${order.positionId}`)) continue;
    items.push({
      id: `minister-order:${order._id.toString()}`,
      category: "government",
      role: "office",
      ownerLabel: `${order.countryId} ${order.positionId}`,
      title: order.orderName,
      subtitle: "Active ministerial directive",
      status: "in_progress",
      actionRequired: false,
      timingKind: "due_turn",
      milestoneLabel: buildTimelineMilestoneLabel("due_turn", order.expiresTurn),
      dueTurn: order.expiresTurn,
      dueAt: null,
      href: `/country/${order.countryId.toLowerCase()}/executive`,
    });
  }

  return items;
}
