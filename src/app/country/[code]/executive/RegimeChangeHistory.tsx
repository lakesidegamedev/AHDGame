"use client";

import { useTranslations } from "next-intl";
import { formatScore } from "@/lib/ui/numbers";
import { toneText } from "@/lib/ui/tone";

interface Entry {
  turn: number;
  previous: number;
  next: number;
  delta: number;
  reason: string;
}

export function RegimeChangeHistory({ entries }: { entries: readonly Entry[] }) {
  const t = useTranslations("profile.regimeChanges");
  const recent = entries
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => b.turn - a.turn || b.index - a.index)
    .slice(0, 12);
  return (
    <details className="rounded-lg border border-card-border p-3 text-body-sm">
      <summary className="cursor-pointer font-semibold">{t("title")}</summary>
      <p className="mt-2 text-muted">{t("description")}</p>
      {recent.length === 0 ? (
        <p className="mt-2 text-muted">{t("empty")}</p>
      ) : (
        <ol className="mt-2 space-y-3">
          {recent.map((entry) => (
            <li key={entry.index}>
              <p className="font-medium">
                {t("turn", { turn: entry.turn })}:{" "}
                <span
                  className={toneText(
                    entry.delta < 0 ? "loss" : entry.delta > 0 ? "gain" : "neutral"
                  )}
                >
                  {entry.delta > 0 ? "+" : ""}
                  {formatScore(entry.delta, 2)}
                </span>{" "}
                ({formatScore(entry.previous, 2)} → {formatScore(entry.next, 2)})
              </p>
              <p className="mt-1 break-words text-muted">{entry.reason.trim() || t("unknown")}</p>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
