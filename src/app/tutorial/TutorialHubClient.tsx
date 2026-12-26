"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { TUTORIAL_CHAPTERS, chapterBlurb } from "@/lib/tutorial/chapters";
import { tutorialWorldFromFlags } from "@/lib/tutorial/world";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import { useHasSession } from "@/contexts/AuthDataContext";
import {
  chapterIdsForPlan,
  isTutorialChapterId,
  TUTORIAL_CHAPTER_IDS,
  type TutorialChapterId,
  type TutorialPlan,
} from "@/lib/onboarding/tutorialPlan";
import { Button } from "@/components/ui/Button";
import { startTutorial } from "@/components/tutorial/TutorialCoach";
import { openTutorialChooser } from "@/components/tutorial/TutorialCoachMount";

/**
 * The tutorial hub: every chapter, what the player has finished, and a way to
 * run any one of them on demand.
 *
 * The coach itself lives in the root layout, so this page only has to tell it
 * what to start. That keeps one implementation of the walkthrough rather than a
 * page-local copy that would drift.
 */

interface PlanResponse {
  plan: TutorialPlan;
  chosen: boolean;
  progress: { chapterId: string; stepId: string } | null;
  completedChapters: string[];
}

export function TutorialHubClient() {
  const t = useTranslations("tutorial");
  const world = tutorialWorldFromFlags(useWorldFlags());
  const [data, setData] = useState<PlanResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [filter, setFilter] = useState<"all" | "plan" | "done">("all");

  // The plan belongs to the signed-in player. A signed-out visitor gets a 401
  // and an "could not load" message for data they do not have yet; skip the
  // request instead and keep the chapter list readable.
  const hasSession = useHasSession();

  const load = useCallback(async () => {
    if (!hasSession) return;
    try {
      const res = await fetch("/api/tutorial/plan", { credentials: "same-origin" });
      if (!res.ok) {
        setLoadFailed(true);
        return;
      }
      setData((await res.json()) as PlanResponse);
    } catch {
      setLoadFailed(true);
    }
  }, [hasSession]);

  // Initial load, plus a refresh on focus: the chooser writes through the same
  // endpoint, so coming back to this tab should show the new plan.
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      if (!cancelled) void load();
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
    };
  }, [load]);

  const planned = data ? new Set(chapterIdsForPlan(data.plan)) : new Set<TutorialChapterId>();
  const done = new Set(data?.completedChapters?.filter(isTutorialChapterId) ?? []);
  const resumeChapter = isTutorialChapterId(data?.progress?.chapterId)
    ? data.progress.chapterId
    : null;

  const totalChapters = TUTORIAL_CHAPTER_IDS.length;
  const completedCount = TUTORIAL_CHAPTER_IDS.filter((id) => done.has(id)).length;
  const plannedCount = TUTORIAL_CHAPTER_IDS.filter((id) => planned.has(id)).length;
  const completionPct =
    totalChapters > 0 ? Math.round((completedCount / totalChapters) * 100) : 0;

  const visibleChapterIds = TUTORIAL_CHAPTER_IDS.filter((id) => {
    if (filter === "plan") return planned.has(id);
    if (filter === "done") return done.has(id);
    return true;
  });

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-display font-bold">{t("hub.title")}</h1>
          <p className="mt-1 text-body text-muted">{t("hub.intro")}</p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => openTutorialChooser()}
            className="rounded-lg border border-card-border bg-card/50 px-3 py-2 text-body font-medium transition-colors hover:border-primary/60"
          >
            {t("hub.changePlan")}
          </button>
          <Button onClick={() => startTutorial()}>
            {resumeChapter ? t("hub.resume") : t("hub.runAll")}
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
        <div className="grid grid-cols-3 gap-px bg-card-border">
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">Completed</div>
            <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
              {completedCount}
            </div>
          </div>
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">In your plan</div>
            <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
              {plannedCount}
            </div>
          </div>
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">Total chapters</div>
            <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
              {totalChapters}
            </div>
          </div>
        </div>
        <div className="h-1.5 bg-track">
          <div
            className="h-full bg-primary transition-all"
            style={{ width: `${completionPct}%` }}
          />
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Filter tutorial chapters"
        className="flex gap-5 overflow-x-auto border-b border-card-border"
      >
        {(
          [
            { id: "all", label: "All", count: totalChapters },
            { id: "plan", label: "In plan", count: plannedCount },
            { id: "done", label: "Completed", count: completedCount },
          ] as const
        ).map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setFilter(tab.id)}
              className={`flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-1 pb-2.5 pt-1 text-body font-medium transition-colors ${
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:text-foreground"
              }`}
            >
              <span>{tab.label}</span>
              <span className="font-mono text-body-sm tabular-nums text-muted">{tab.count}</span>
            </button>
          );
        })}
      </div>

      {loadFailed && (
        <p className="rounded-lg border border-card-border bg-card/50 p-4 text-body text-muted">
          {t("hub.loadFailed")}
        </p>
      )}

      {visibleChapterIds.length === 0 ? (
        <div className="rounded-xl border border-card-border bg-card p-6 text-center text-body text-muted">
          No chapters match this filter.
        </div>
      ) : (
        <ul className="space-y-3">
          {visibleChapterIds.map((id) => {
            const chapter = TUTORIAL_CHAPTERS[id];
            const inPlan = planned.has(id);
            const finished = done.has(id);
            return (
              <li
                key={id}
                className="rounded-xl border border-card-border bg-card/50 p-4 shadow-card sm:p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="flex items-center gap-2 text-body-lg font-semibold">
                      {t(chapter.title)}
                      {finished && (
                        <span className="rounded-full bg-success/15 px-2 py-0.5 text-body-sm font-medium uppercase tracking-wide text-success">
                          {t("hub.done")}
                        </span>
                      )}
                      {!finished && inPlan && (
                        <span className="rounded-full border border-card-border px-2 py-0.5 text-body-sm font-medium text-muted">
                          {t("hub.inYourTour")}
                        </span>
                      )}
                    </h2>
                    <p className="mt-1 text-body text-muted">{t(chapterBlurb(chapter, world))}</p>
                    <p className="mt-1 text-body-sm text-muted">
                      {t("hub.aboutMinutes", { minutes: chapter.estimatedMinutes })}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {chapter.wikiPathSlug && (
                      <Link
                        href={`/wiki/paths/${chapter.wikiPathSlug}`}
                        className="rounded-lg px-3 py-2 text-body text-muted transition-colors hover:text-foreground"
                      >
                        {t("hub.readMore")}
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => startTutorial(id)}
                      className="rounded-lg border border-card-border bg-card px-3 py-2 text-body font-medium transition-colors hover:border-primary/60"
                    >
                      {finished ? t("hub.replay") : t("hub.start")}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
