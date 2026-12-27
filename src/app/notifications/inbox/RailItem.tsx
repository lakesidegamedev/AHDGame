/**
 * RailItem: a clean, scannable row in the inbox rail list.
 * Keeps visual emphasis only for unread decisions and urgent alerts so routine
 * updates do not compete for attention.
 */

"use client";

import { Archive } from "lucide-react";
import type { InboxItem } from "@/lib/inbox/inboxItem";
import { Avatar } from "./Avatar";

interface RailItemProps {
  item: InboxItem;
  selected: boolean;
  compact: boolean;
  onSelect: () => void;
  onArchive?: () => void;
}

export function RailItem({ item, selected, compact, onSelect, onArchive }: RailItemProps) {
  const isUrgent = item.urgency === "urgent";
  const isDecision = Boolean(item.pendingVote || item.action);
  const accentBar = isUrgent
    ? "bg-error"
    : isDecision
      ? "bg-primary"
      : item.unread
        ? "bg-foreground/25"
        : "bg-transparent";

  const eyebrow = item.pendingVote
    ? item.type === "party_whip_issued"
      ? "Party request pending"
      : "Vote pending"
    : item.action
      ? "Needs you"
      : item.label;

  const eyebrowClass =
    item.pendingVote || item.action
      ? "text-primary font-semibold"
      : isUrgent
        ? "text-error font-semibold"
        : "text-muted font-medium";

  return (
    <div className="ahd-cv-row relative">
      <button
        type="button"
        id={"inbox-row-" + item.id}
        onClick={onSelect}
        className={[
          "group relative w-full overflow-hidden text-left transition-colors",
          "motion-reduce:transition-none",
          compact ? "py-2.5 px-3.5" : "py-3.5 px-4",
          onArchive ? "pr-11" : "",
          selected
            ? "bg-card-elevated border-b border-primary/30"
            : "border-b border-card-border/70 hover:bg-card-elevated/45",
        ]
          .filter(Boolean)
          .join(" ")}
        aria-current={selected ? "true" : undefined}
      >
        <span className={`absolute inset-y-0 left-0 w-[3px] ${accentBar}`} aria-hidden="true" />

        <div className="flex items-start gap-2.5 pl-1">
          {item.kind === "mail" && (
            <div className="mt-0.5 shrink-0">
              <Avatar name={item.counterpartName ?? "?"} />
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-body-sm">
              <span className={`truncate ${eyebrowClass}`}>{eyebrow}</span>
              {item.kind === "mail" && item.counterpartName && (
                <span className="truncate text-muted">from {item.counterpartName}</span>
              )}
              <span className="ml-auto shrink-0 font-mono text-muted tabular-nums">
                {item.turn ? `Turn ${item.turn} · ` : ""}
                {item.time}
              </span>
            </div>

            <div className="mt-1 flex items-start gap-2">
              {item.unread && (
                <span
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${isUrgent ? "bg-error" : "bg-primary"}`}
                  aria-label="Unread"
                />
              )}
              <p
                className={[
                  "line-clamp-2 text-body leading-snug",
                  item.unread || item.pendingVote
                    ? "font-semibold text-foreground"
                    : "font-normal text-muted",
                ].join(" ")}
              >
                {item.title}
              </p>
            </div>

            {!compact && item.body && (
              <p className="mt-1 line-clamp-1 text-body-sm text-muted">
                {previewSentence(item.body)}
              </p>
            )}
          </div>
        </div>
      </button>
      {onArchive && (
        <button
          type="button"
          className="absolute right-1.5 top-2 rounded p-2 text-muted opacity-75 hover:bg-card-elevated hover:text-foreground hover:opacity-100"
          aria-label={`Archive ${item.title}`}
          title="Archive"
          onClick={onArchive}
        >
          <Archive className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}

/**
 * The list preview ends on a whole thought: the first sentence when it fits
 * cleanly, else the raw trimmed text. Uses plain string scanning (no regex).
 */
export function previewSentence(body: string | null | undefined): string {
  const text = (body ?? "").trim();
  const limit = Math.min(text.length, 150);
  for (let i = 20; i < limit; i++) {
    const ch = text[i];
    if (ch === "." || ch === "!" || ch === "?") {
      const next = text[i + 1];
      if (next === undefined || next === " " || next === "\n" || next === "\t") {
        return text.slice(0, i + 1);
      }
    }
  }
  return text;
}
