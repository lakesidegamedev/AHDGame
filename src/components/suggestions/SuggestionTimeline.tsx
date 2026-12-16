"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { LocalTime } from "@/components/time/LocalTime";
import type { SuggestionTimelineEvent } from "@/lib/suggestions/timeline";

export function SuggestionTimeline({ events }: { events: SuggestionTimelineEvent[] }) {
  const headingId = useId();
  const t = useTranslations("layout.suggestionTimeline");
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-xl border border-card-border bg-card p-4"
    >
      <h2 id={headingId} className="text-body font-semibold text-foreground">
        {t("title")}
      </h2>
      <ol className="mt-3 space-y-3 border-s border-card-border ps-4">
        {events.map(({ kind, at, message, stage }, index) => (
          <li key={`${at}:${kind}:${index}`} className="relative min-w-0">
            <span
              aria-hidden
              className="absolute -start-5 top-1.5 size-2 rounded-full bg-primary"
            />
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="text-body-sm font-medium text-foreground">
                {t(kind === "update" && stage ? stage : kind)}
              </span>
              {stage && kind !== "update" && (
                <span className="text-body-sm text-muted">{t(stage)}</span>
              )}
              <LocalTime value={at} className="text-body-sm text-muted" />
            </div>
            {message && (
              <p className="mt-0.5 whitespace-pre-wrap break-words text-body text-foreground">
                {message}
              </p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
