import { corporateVotes } from "@/lib/sidebarWidgets/dueSoon/corporate";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationVotesCollection } from "@/lib/db/repositories/corporationVotes";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { buildTimelineMilestoneLabel, computeShareIssuanceEstimate } from "../rules/timelineRules";
import type { TimelineContext, TimelineItem } from "../types";

const RECENT_FILLED_HOURS_MS = 24 * 3_600_000;

function corpHref(corp: { _id: { toString(): string }; sequentialId?: number }): string {
  return `/corporation/${corp.sequentialId ?? corp._id.toString()}`;
}

export async function loadMarketTimelineItems(ctx: TimelineContext): Promise<TimelineItem[]> {
  const ceoCorpIds = ctx.ceoCorporations.map((c) => c._id);
  const ceoCorpById = new Map(ctx.ceoCorporations.map((c) => [c._id.toString(), c]));
  const items: TimelineItem[] = [];

  for (const corp of ctx.ceoCorporations) {
    const issuance = corp.pendingShareIssuance;
    if (!issuance || issuance.remainingShares <= 0) continue;

    const estimate = computeShareIssuanceEstimate({
      requestedShares: issuance.requestedShares,
      remainingShares: issuance.remainingShares,
      currentTurn: ctx.currentTurn,
    });
    const corpIdStr = corp._id.toString();

    items.push({
      id: `share-issue:${corpIdStr}`,
      category: "markets",
      role: "corporation",
      ownerLabel: corp.name,
      corporationId: corpIdStr,
      corporationName: corp.name,
      title: `${corp.name} share issue (${issuance.source})`,
      subtitle: `${estimate.placedShares.toLocaleString("en-US")} / ${issuance.requestedShares.toLocaleString("en-US")} shares placed`,
      status: "waiting",
      actionRequired: false,
      timingKind: estimate.timingKind,
      milestoneLabel: estimate.milestoneLabel,
      dueTurn: estimate.earliestFinishTurn,
      dueAt: null,
      progress: {
        completed: estimate.placedShares,
        total: issuance.requestedShares,
        unit: "shares",
        summary: `${estimate.placedShares.toLocaleString("en-US")} placed, ${issuance.remainingShares.toLocaleString("en-US")} remaining`,
      },
      href: `${corpHref(corp)}/shares`,
    });
  }

  const shareholderVotesPromise = corporateVotes(ctx.dueSoonCtx);

  const openOrdersPromise = shareOrdersCollection(ctx.db)
    .find(
      {
        $or: [
          { characterId: ctx.characterId, status: "open" },
          ...(ceoCorpIds.length > 0
            ? [{ placerCorporationId: { $in: ceoCorpIds }, status: "open" as const }]
            : []),
        ],
      },
      {
        projection: {
          corporationId: 1,
          placerCorporationId: 1,
          type: 1,
          shares: 1,
          sharesRemaining: 1,
          pricePerShare: 1,
          operatingReserveTrim: 1,
          updatedAt: 1,
        },
      }
    )
    .limit(25)
    .toArray();

  const recentFilledOrdersPromise = shareOrdersCollection(ctx.db)
    .find(
      {
        characterId: ctx.characterId,
        status: "filled",
        updatedAt: { $gte: new Date(ctx.now.getTime() - RECENT_FILLED_HOURS_MS) },
      },
      {
        projection: {
          corporationId: 1,
          type: 1,
          shares: 1,
          updatedAt: 1,
        },
      }
    )
    .limit(10)
    .toArray();

  const bondsPromise = bondsCollection(ctx.db)
    .find(
      {
        matured: false,
        defaulted: false,
        $or: [
          { "holders.characterId": ctx.characterId },
          ...(ceoCorpIds.length > 0 ? [{ corporationId: { $in: ceoCorpIds } }] : []),
        ],
      },
      {
        projection: {
          issuerName: 1,
          issuerType: 1,
          maturityTurn: 1,
          corporationId: 1,
          countryId: 1,
        },
      }
    )
    .limit(25)
    .toArray();

  const loansPromise = bankLoansCollection(ctx.db)
    .find(
      {
        status: { $in: ["pending", "current", "arrears"] },
        $or: [
          { borrowerType: "character", borrowerId: ctx.characterId },
          ...(ceoCorpIds.length > 0
            ? [{ borrowerType: "corporation" as const, borrowerId: { $in: ceoCorpIds } }]
            : []),
        ],
      },
      {
        projection: {
          borrowerType: 1,
          borrowerId: 1,
          principal: 1,
          outstanding: 1,
          currency: 1,
          originatedTurn: 1,
          termTurns: 1,
          status: 1,
          arrearsTurns: 1,
        },
      }
    )
    .limit(25)
    .toArray();

  const corpBallotsPromise =
    ceoCorpIds.length > 0
      ? corporationVotesCollection(ctx.db)
          .find(
            { corporationId: { $in: ceoCorpIds }, status: "open" },
            { projection: { corporationId: 1, type: 1, deadlineAtTurn: 1 } }
          )
          .limit(20)
          .toArray()
      : Promise.resolve([]);

  const [shareholderVotes, openOrders, recentFilledOrders, bonds, loans, corpBallots] =
    await Promise.all([
      shareholderVotesPromise,
      openOrdersPromise,
      recentFilledOrdersPromise,
      bondsPromise,
      loansPromise,
      corpBallotsPromise,
    ]);

  for (const vote of shareholderVotes) {
    items.push({
      id: `markets:${vote.id}`,
      category: "markets",
      role: "personal",
      ownerLabel: ctx.characterName,
      title: vote.subject,
      subtitle: vote.kind === "privatizationVote" ? "Privatization vote" : "Shareholder ballot",
      status: "action_required",
      actionRequired: true,
      timingKind: "due_turn",
      milestoneLabel: buildTimelineMilestoneLabel("due_turn", vote.dueTurn),
      dueTurn: vote.dueTurn,
      dueAt: null,
      href: vote.href,
    });
  }

  for (const ballot of corpBallots) {
    const corp = ceoCorpById.get(ballot.corporationId.toString());
    if (!corp) continue;
    const dueTurn = ballot.deadlineAtTurn;
    items.push({
      id: `ceo-corp-vote:${ballot._id.toString()}`,
      category: "markets",
      role: "corporation",
      ownerLabel: corp.name,
      corporationId: corp._id.toString(),
      corporationName: corp.name,
      title: `${corp.name}: ${ballot.type.replaceAll("_", " ")} vote`,
      subtitle: "Open shareholder ballot before execution",
      status: "in_progress",
      actionRequired: false,
      timingKind: "due_turn",
      milestoneLabel: buildTimelineMilestoneLabel("due_turn", dueTurn),
      dueTurn,
      dueAt: null,
      href: corpHref(corp),
    });
  }

  for (const order of openOrders) {
    const placerCorp = order.placerCorporationId
      ? ceoCorpById.get(order.placerCorporationId.toString())
      : undefined;
    const filled = Math.max(0, order.shares - order.sharesRemaining);
    const hasTrim = Boolean(order.operatingReserveTrim);

    items.push({
      id: `share-order:${order._id.toString()}`,
      category: "markets",
      role: placerCorp ? "corporation" : "personal",
      ownerLabel: placerCorp ? placerCorp.name : ctx.characterName,
      corporationId: order.corporationId.toString(),
      corporationName: placerCorp?.name,
      title: `Open ${order.type} order (${order.sharesRemaining.toLocaleString("en-US")} remaining)`,
      subtitle: `${filled.toLocaleString("en-US")} / ${order.shares.toLocaleString("en-US")} shares filled`,
      status: hasTrim ? "stalled" : "waiting",
      actionRequired: false,
      timingKind: "waiting_market",
      milestoneLabel: buildTimelineMilestoneLabel("waiting_market", null),
      dueTurn: null,
      dueAt: null,
      progress: {
        completed: filled,
        total: order.shares,
        unit: "shares",
        summary: `${filled.toLocaleString("en-US")} / ${order.shares.toLocaleString("en-US")} shares filled`,
      },
      warningNote: hasTrim ? order.operatingReserveTrim?.reason : null,
      href: "/portfolio",
    });
  }

  for (const order of recentFilledOrders) {
    items.push({
      id: `share-order-filled:${order._id.toString()}`,
      category: "markets",
      role: "personal",
      ownerLabel: ctx.characterName,
      corporationId: order.corporationId.toString(),
      title: `Share ${order.type} order filled (${order.shares.toLocaleString("en-US")} shares)`,
      subtitle: "Completed order",
      status: "completed",
      actionRequired: false,
      timingKind: "completed_turn",
      milestoneLabel: "Completed recently",
      dueTurn: null,
      dueAt: order.updatedAt.toISOString(),
      completedTurn: ctx.currentTurn,
      href: "/portfolio",
    });
  }

  for (const bond of bonds) {
    const issuerCorp = bond.corporationId
      ? ceoCorpById.get(bond.corporationId.toString())
      : undefined;
    items.push({
      id: `bond:${bond._id.toString()}`,
      category: "markets",
      role: issuerCorp ? "corporation" : "personal",
      ownerLabel: issuerCorp ? issuerCorp.name : ctx.characterName,
      corporationId: issuerCorp?._id.toString(),
      corporationName: issuerCorp?.name,
      title:
        bond.issuerName ??
        `${bond.countryId ?? ""} ${bond.issuerType ?? "sovereign"} bond maturity`.trim(),
      subtitle: issuerCorp ? "Corporate bond repayment" : "Bond maturity",
      status: "in_progress",
      actionRequired: false,
      timingKind: "due_turn",
      milestoneLabel: buildTimelineMilestoneLabel("due_turn", bond.maturityTurn),
      dueTurn: bond.maturityTurn,
      dueAt: null,
      href: issuerCorp
        ? `/portfolio/corporation/${issuerCorp.sequentialId ?? issuerCorp._id.toString()}`
        : "/portfolio",
    });
  }

  for (const loan of loans) {
    const corpBorrower =
      loan.borrowerType === "corporation" && loan.borrowerId
        ? ceoCorpById.get(loan.borrowerId.toString())
        : undefined;
    const dueTurn = loan.originatedTurn + loan.termTurns;
    const isArrears = loan.status === "arrears";
    const isPending = loan.status === "pending";

    items.push({
      id: `loan:${loan._id.toString()}`,
      category: "markets",
      role: corpBorrower ? "corporation" : "personal",
      ownerLabel: corpBorrower ? corpBorrower.name : ctx.characterName,
      corporationId: corpBorrower?._id.toString(),
      corporationName: corpBorrower?.name,
      title: `Bank loan (${loan.currency} ${Math.round(loan.outstanding).toLocaleString("en-US")} outstanding)`,
      subtitle: isPending
        ? "Awaiting bank approval"
        : isArrears
          ? "Loan in arrears"
          : "Scheduled principal & interest",
      status: isArrears ? "stalled" : isPending ? "waiting" : "in_progress",
      actionRequired: isArrears,
      timingKind: isPending ? "waiting_market" : "due_turn",
      milestoneLabel: isPending
        ? "Waiting for lender approval"
        : buildTimelineMilestoneLabel("due_turn", dueTurn),
      dueTurn: isPending ? null : dueTurn,
      dueAt: null,
      warningNote: isArrears
        ? `Arrears for ${loan.arrearsTurns ?? 1} turn(s); fund balance needed`
        : null,
      href: "/portfolio",
    });
  }

  return items;
}
