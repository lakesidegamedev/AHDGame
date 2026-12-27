"use client";

import Link from "next/link";
import type { InboxItem } from "@/lib/inbox/inboxItem";
import { useGameTurnStatus } from "@/hooks/useGameEvents";
import { formatGameMonth } from "@/lib/utils/gameDate";
import { STARTING_YEAR } from "@/lib/constants/turnTime";
import { Button } from "@/components/ui/Button";
import { CatChip } from "./CatChip";
import { categoryVisualFor, URGENCY_VISUALS } from "./inboxVisuals";

interface NotifDetailProps {
  item: InboxItem;
  sourceHref?: string;
  onArchive: () => void;
  onSnooze: () => void;
}

export function NotifDetail({ item, sourceHref, onArchive, onSnooze }: NotifDetailProps) {
  const turnStatus = useGameTurnStatus();
  const gameMonth =
    item.createdAt && turnStatus?.lastTurnProcessed
      ? formatGameMonth(item.createdAt, {
          currentTurn: turnStatus.currentTurn,
          lastTurnProcessed: turnStatus.lastTurnProcessed,
          startingYear: turnStatus.startingYear ?? STARTING_YEAR,
          preIterationActive: turnStatus.preIterationActive,
          preIterationTurns: turnStatus.preIterationTurns,
        })
      : null;
  const category = categoryVisualFor(item);
  const urgency = URGENCY_VISUALS[item.urgency];
  const showUrgency = !item.pendingVote && (item.action || item.urgency !== "update");

  return (
    <div className="flex h-full flex-col">
      {/* Content takes only the room it needs, so Snooze and Archive sit right
          under a short message instead of at the far bottom of the pane. A long
          message still scrolls with the actions pinned below it. */}
      <div className="min-h-0 overflow-y-auto p-5 sm:p-7">
        {/* Header row */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <CatChip category={item.category} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`text-body-sm font-bold uppercase tracking-[0.16em] ${category.text}`}
                >
                  {category.label}
                </span>
                <span className="text-muted/50">·</span>
                <span className="text-body-sm font-medium text-muted">{item.label}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm text-muted">
                <span>{item.time === "now" ? "Just now" : `${item.time} ago`}</span>
                {item.turn && <span>· Turn {item.turn}</span>}
                {gameMonth && (
                  <>
                    <span>·</span>
                    <span>{gameMonth}</span>
                  </>
                )}
              </div>
            </div>
          </div>
          {showUrgency && (
            <span
              className={`hidden shrink-0 rounded-full border px-2.5 py-1 text-body-sm font-bold uppercase tracking-wide sm:inline-flex ${urgency.wash} ${urgency.border} ${urgency.text}`}
            >
              {item.action ? "Needs your attention" : urgency.label}
            </span>
          )}
        </div>

        {/* Headline */}
        <div className="mt-7">
          <h3 className="text-body-lg font-semibold leading-tight text-foreground">{item.title}</h3>
          <p className="mt-4 whitespace-pre-wrap text-body leading-7 text-foreground/85">
            {item.body}
          </p>
        </div>

        {/* Mobile urgency marker */}
        {showUrgency && (
          <div className="mt-4 sm:hidden">
            <span
              className={`inline-flex rounded-full border px-2.5 py-1 text-body-sm font-bold uppercase tracking-wide ${urgency.wash} ${urgency.border} ${urgency.text}`}
            >
              {item.action ? "Needs your attention" : urgency.label}
            </span>
          </div>
        )}

        {/* Context strip */}
        {item.meta && item.meta.length > 0 && (
          <dl
            className={`mt-5 grid gap-px overflow-hidden rounded-xl border border-card-border bg-card-border ${
              item.meta.length === 1
                ? "grid-cols-1"
                : item.meta.length === 2
                  ? "grid-cols-2"
                  : item.meta.length === 3
                    ? "grid-cols-2 sm:grid-cols-3 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1"
                    : "grid-cols-2 sm:grid-cols-4"
            }`}
          >
            {item.meta.map(([label, value]) => (
              <div key={label} className="min-w-0 bg-card-elevated/50 px-3.5 py-3">
                <dt className="truncate text-body-sm font-medium uppercase tracking-[0.05em] text-muted">
                  {label}
                </dt>
                <dd className="mt-1 truncate text-body font-semibold text-foreground" title={value}>
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {/* Source CTA */}
        {item.source && (
          <div
            className={
              item.pendingVote
                ? "mt-6 rounded-xl border border-primary/35 border-l-4 border-l-primary bg-primary/5 p-4"
                : "mt-6 rounded-xl border border-card-border border-l-4 border-l-primary/70 bg-card-elevated/30 p-4"
            }
          >
            <p className="text-body font-semibold text-foreground">
              {item.pendingVote
                ? item.type === "party_whip_issued"
                  ? "Your party request is still open"
                  : "Your vote is still open"
                : "Continue the thread"}
            </p>
            <p className="mt-1 text-body-sm text-muted">
              {item.pendingVote
                ? "Review the bill and your options before deciding."
                : (item.source.hint ?? "Open the relevant game screen to act on this update.")}
            </p>
            <Link
              href={sourceHref ?? item.source.href}
              className="mt-3 inline-flex min-h-12 w-full sm:w-auto justify-center items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-body font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              {item.source.label}
              <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5l7 7-7 7"
                />
              </svg>
            </Link>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex shrink-0 items-center justify-start gap-1.5 border-t border-card-border bg-card-elevated/25 px-5 py-3 sm:px-7">
        <Button
          variant="ghost"
          size="sm"
          className="min-h-12 lg:min-h-0"
          onClick={onSnooze}
          aria-label="Snooze"
        >
          <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
            />
          </svg>
          Snooze
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-12 lg:min-h-0"
          onClick={onArchive}
          aria-label="Archive"
        >
          <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4"
            />
          </svg>
          Archive
        </Button>
      </div>
    </div>
  );
}
