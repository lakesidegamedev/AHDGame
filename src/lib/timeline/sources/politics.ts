import {
  nationalBillVotes,
  presidentialBillActions,
} from "@/lib/sidebarWidgets/dueSoon/nationalBills";
import { stateBillActions } from "@/lib/sidebarWidgets/dueSoon/stateBills";
import { confirmationVotes, partyBallots } from "@/lib/sidebarWidgets/dueSoon/politics";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import type { DueSoonItem } from "@/lib/sidebarWidgets/dueSoon/types";
import { buildTimelineMilestoneLabel } from "../rules/timelineRules";
import type { TimelineContext, TimelineItem } from "../types";

const CANDIDACY_LIMIT = 15;

function mapDueSoonPoliticalKind(item: DueSoonItem): TimelineItem {
  const dueAtIso = item.dueAt;
  const dueTurn = item.dueTurn;
  const timingKind = dueTurn !== null ? "due_turn" : "closing_at";
  const labelMap: Record<DueSoonItem["kind"], string> = {
    billVote: "Bill vote",
    overrideVote: "Veto override vote",
    billSign: "Sign or veto bill",
    stateBillVote: "State bill vote",
    stateOverrideVote: "State veto override vote",
    stateBillSign: "Sign or veto state bill",
    corpVote: "Shareholder vote",
    privatizationVote: "Privatization vote",
    debate: "Debate response",
    partyElection: "Party leadership ballot",
    confirmation: "Confirmation vote",
  };

  return {
    id: `politics:${item.id}`,
    category: "politics",
    role: item.kind === "partyElection" ? "personal" : "office",
    ownerLabel: labelMap[item.kind],
    title: item.subject,
    subtitle: item.position ? `${labelMap[item.kind]} (${item.position})` : labelMap[item.kind],
    status: "action_required",
    actionRequired: true,
    timingKind,
    milestoneLabel: buildTimelineMilestoneLabel(timingKind, dueTurn, "Deadline pending"),
    dueTurn,
    dueAt: dueAtIso,
    href: item.href,
  };
}

export async function loadPoliticalTimelineItems(ctx: TimelineContext): Promise<TimelineItem[]> {
  const [billVotes, execBills, stateBills, confirmations, ballots, candidacies] = await Promise.all(
    [
      nationalBillVotes(ctx.dueSoonCtx),
      presidentialBillActions(ctx.dueSoonCtx),
      stateBillActions(ctx.dueSoonCtx),
      confirmationVotes(ctx.dueSoonCtx),
      partyBallots(ctx.dueSoonCtx),
      electionCandidatesCollection(ctx.db)
        .find({ characterId: ctx.characterId, status: "active" }, { projection: { electionId: 1 } })
        .limit(CANDIDACY_LIMIT)
        .toArray(),
    ]
  );

  const items: TimelineItem[] = [
    ...billVotes,
    ...execBills,
    ...stateBills,
    ...confirmations,
    ...ballots,
  ].map((item) => mapDueSoonPoliticalKind(item));

  if (candidacies.length > 0) {
    const electionIds = candidacies.map((c) => c.electionId);
    const races = await electionsCollection(ctx.db)
      .find(
        {
          _id: { $in: electionIds },
          status: { $in: ["active", "upcoming"] },
        },
        {
          projection: {
            electionType: 1,
            state: 1,
            countryId: 1,
            status: 1,
            endTurn: 1,
            primaryEndTurn: 1,
            endTime: 1,
            primaryEndTime: 1,
          },
        }
      )
      .toArray();

    for (const race of races) {
      const isPrimary = race.primaryEndTurn != null && ctx.currentTurn < race.primaryEndTurn;
      const dueTurn = (isPrimary ? race.primaryEndTurn : race.endTurn) ?? race.endTurn ?? null;
      const rawDate = (isPrimary ? race.primaryEndTime : race.endTime) ?? race.endTime;
      const dueAt = rawDate ? rawDate.toISOString() : null;
      const timingKind = dueTurn !== null ? "due_turn" : "closing_at";
      const statusLabel = isPrimary
        ? "Primary ballot"
        : race.status === "upcoming"
          ? "Filing / upcoming race"
          : "General election";

      items.push({
        id: `election:${race._id.toString()}`,
        category: "politics",
        role: "personal",
        ownerLabel: ctx.characterName,
        title: `${race.countryId} ${race.state} ${race.electionType}`,
        subtitle: statusLabel,
        status: "in_progress",
        actionRequired: false,
        timingKind,
        milestoneLabel: buildTimelineMilestoneLabel(timingKind, dueTurn, "Scheduled close"),
        dueTurn,
        dueAt,
        href: `/elections/${race._id.toString()}`,
      });
    }
  }

  return items;
}
