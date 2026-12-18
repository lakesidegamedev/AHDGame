"use client";

import { useEffect, useState } from "react";
import { Sparkles, ChevronUp, ChevronDown } from "lucide-react";
import { fetchJson } from "@/lib/observability/fetchJson";

interface NotificationSummaryPayload {
  headline: string;
  bullets: string[];
  actionCount: number;
  unreadCount: number;
  model: string;
  generatedAt: string;
  nextRefreshAt: string;
}

function formatAge(iso: string): string {
  const diffMs = Math.max(0, Date.now() - Date.parse(iso));
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function SummaryCard() {
  const [summary, setSummary] = useState<NotificationSummaryPayload | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (typeof fetch !== "function") return;
    fetchJson<{ summary?: NotificationSummaryPayload | null }>("/api/notifications?summary=1", {
      feature: "notifications-summary",
    })
      .then((data) => {
        if (cancelled) return;
        setLoadFailed(false);
        if (data?.summary) {
          setSummary(data.summary);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        void err;
        setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loadFailed || !summary || summary.unreadCount === 0) return null;

  return (
    <section
      aria-label="Notification briefing"
      className="mb-4 rounded-xl border border-primary/25 bg-card p-4 shadow-sm"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted">
            <span className="inline-flex items-center gap-1.5 font-semibold text-primary">
              <Sparkles className="h-3.5 w-3.5" aria-hidden />
              Briefing
            </span>
            <span>Updated {formatAge(summary.generatedAt)}</span>
            {summary.actionCount > 0 && (
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-body-sm font-semibold text-primary">
                {summary.actionCount} need action
              </span>
            )}
          </div>
          <p className="mt-1 text-body font-semibold text-foreground">{summary.headline}</p>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          className="shrink-0 rounded-md p-1.5 text-muted hover:bg-card-elevated hover:text-foreground"
          title={collapsed ? "Show briefing details" : "Collapse briefing"}
        >
          {collapsed ? (
            <ChevronDown className="h-4 w-4" aria-hidden />
          ) : (
            <ChevronUp className="h-4 w-4" aria-hidden />
          )}
        </button>
      </div>

      {!collapsed && summary.bullets.length > 0 && (
        <ul className="mt-2.5 space-y-1 border-t border-card-border/70 pt-2.5 text-body-sm text-foreground/85">
          {summary.bullets.map((bullet, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span
                className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/70"
                aria-hidden
              />
              <span>{bullet}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
