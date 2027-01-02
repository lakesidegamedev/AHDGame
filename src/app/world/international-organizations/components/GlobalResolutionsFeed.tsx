"use client";

import { useState } from "react";
import Link from "next/link";
import type { OrganizationResolutionType } from "@/lib/db/types/internationalOrganization";
import type { OrgSummary } from "../orgTypes";
import { orgHref } from "../orgRouting";
import { buildResolutionFeed } from "./resolutionFeed";

const PAGE_SIZE = 10;

/**
 * Keyed by `OrganizationResolutionType`, not `string`: a missing entry falls
 * through to the raw enum value below, so a new resolution type would otherwise
 * ship into the feed reading "join_conflict" with nothing failing. Typed this way
 * it does not compile until the label exists.
 */
const TYPE_LABEL: Record<OrganizationResolutionType, string> = {
  free_trade_agreement: "Free-trade agreement",
  sanctions: "Sanctions",
  directive: "Directive",
  joint_statement: "Joint statement",
  aid_package: "Aid package",
  set_dues: "Dues change",
  set_posture: "Alert posture",
  fund_agency: "Agency funding",
  suspend_member: "Member suspension",
  declare_war: "Declaration of war",
  join_conflict: "Entry into a conflict",
};

/** Cross-org activity feed: pending votes + active resolutions across every org. */
export function GlobalResolutionsFeed({
  orgs,
  currentTurn,
}: {
  orgs: OrgSummary[];
  currentTurn: number;
}) {
  const feed = buildResolutionFeed(orgs);
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "active">("all");
  const [page, setPage] = useState(0);

  const pendingCount = feed.filter((item) => item.status === "pending").length;
  const activeCount = feed.filter((item) => item.status !== "pending").length;
  const filteredFeed =
    statusFilter === "all"
      ? feed
      : statusFilter === "pending"
        ? feed.filter((item) => item.status === "pending")
        : feed.filter((item) => item.status !== "pending");

  const pageCount = Math.max(1, Math.ceil(filteredFeed.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const visible = filteredFeed.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h3 className="text-body-lg font-semibold text-muted">Across all organizations</h3>
        {feed.length > 0 && (
          <div
            role="tablist"
            aria-label="Filter resolutions by status"
            className="flex gap-4 overflow-x-auto border-b border-card-border"
          >
            {(
              [
                { id: "all", label: "All", count: feed.length },
                { id: "pending", label: "Voting", count: pendingCount },
                { id: "active", label: "In force", count: activeCount },
              ] as const
            ).map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setStatusFilter(tab.id);
                    setPage(0);
                  }}
                  className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-1 pb-2 pt-1 text-body-sm font-medium transition-colors ${
                    active
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:text-foreground"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-body-sm tabular-nums text-muted">
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {feed.length === 0 ? (
        <div className="rounded-xl border border-card-border bg-card p-5">
          <p className="text-body text-muted">No resolutions across organizations.</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-xl border border-card-border bg-card p-5">
          <p className="text-body text-muted">No resolutions match this filter.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {visible.map((item) => {
            const turnsLeft =
              item.closesOnTurn != null ? Math.max(0, item.closesOnTurn - currentTurn) : null;
            return (
              <Link
                key={item._id}
                href={orgHref({ id: item.orgId })}
                className={`card-hover flex flex-wrap items-center justify-between gap-2 rounded-lg border border-card-border border-l-2 bg-card p-3 ${
                  item.status === "pending" ? "border-l-warning" : "border-l-success"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate text-body font-medium text-foreground">{item.title}</div>
                  <div className="text-body-sm text-muted">
                    {item.orgShortName} · {TYPE_LABEL[item.type] ?? item.type}
                  </div>
                </div>
                {item.status === "pending" ? (
                  <span className="shrink-0 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 font-mono text-body-sm font-medium tabular-nums text-warning">
                    Voting{turnsLeft != null ? ` · ${turnsLeft}t left` : ""}
                  </span>
                ) : (
                  <span className="shrink-0 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-body-sm font-medium text-success">
                    In force
                  </span>
                )}
              </Link>
            );
          })}

          {pageCount > 1 && (
            <div className="flex items-center justify-between pt-1 text-body-sm text-muted">
              <span className="font-mono tabular-nums">
                {safePage * PAGE_SIZE + 1}–{safePage * PAGE_SIZE + visible.length} of{" "}
                {filteredFeed.length}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage(safePage - 1)}
                  disabled={safePage === 0}
                  className="rounded-md border border-card-border px-2 py-1 font-medium text-foreground transition-colors hover:bg-card-elevated disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="font-mono tabular-nums">
                  Page {safePage + 1} / {pageCount}
                </span>
                <button
                  type="button"
                  onClick={() => setPage(safePage + 1)}
                  disabled={safePage >= pageCount - 1}
                  className="rounded-md border border-card-border px-2 py-1 font-medium text-foreground transition-colors hover:bg-card-elevated disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
