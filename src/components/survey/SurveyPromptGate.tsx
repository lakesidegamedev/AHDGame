"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { useOptionalAuthMe } from "@/contexts/AuthDataContext";
import { usePlayerSurvey } from "@/lib/analytics/playerSurvey";
import {
  ensureSurveyPromptNotification,
  SURVEY_PROMPT_SEEN_STORAGE_PREFIX,
  surveyPromptKey,
} from "@/lib/notifications/surveyPrompt";

export function SurveyPromptGate() {
  const auth = useOptionalAuthMe();
  const pathname = usePathname();
  const enabled = Boolean(auth?.user?.id) && !auth?.user?.singleplayer;
  const snapshot = usePlayerSurvey(enabled);
  const survey = snapshot.status === "ready" ? snapshot.survey : null;
  const surveyKey = survey ? surveyPromptKey(survey.id, survey.current_iteration) : null;
  const blocked = Boolean(
    auth?.user?.character?.needsStatAllocation ||
    auth?.user?.character?.needsWealthTierRepick ||
    auth?.navData?.pendingSeasonRecapId
  );
  const [open, setOpen] = useState(false);
  const ensuredRef = useRef<string | null>(null);
  const openedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!survey || !surveyKey) {
      openedRef.current = null;
      const timer = setTimeout(() => setOpen(false), 0);
      return () => clearTimeout(timer);
    }
    if (ensuredRef.current !== surveyKey) {
      ensuredRef.current = surveyKey;
      void ensureSurveyPromptNotification(survey.id, survey.current_iteration);
    }
    if (blocked || pathname === "/survey") {
      const timer = setTimeout(() => setOpen(false), 0);
      return () => clearTimeout(timer);
    }
    if (openedRef.current === surveyKey) return;

    const storageKey = `${SURVEY_PROMPT_SEEN_STORAGE_PREFIX}${surveyKey}`;
    let alreadyShown = false;
    try {
      alreadyShown = window.sessionStorage.getItem(storageKey) !== null;
    } catch {
      alreadyShown = false;
    }
    openedRef.current = surveyKey;
    if (alreadyShown) return;
    try {
      window.sessionStorage.setItem(storageKey, "1");
    } catch {
      // The prompt still shows once for this mount when storage is unavailable.
    }
    const timer = setTimeout(() => setOpen(true), 0);
    return () => clearTimeout(timer);
  }, [survey, surveyKey, blocked, pathname]);

  if (!open || !survey) return null;

  const close = () => setOpen(false);

  return (
    <div
      className="fixed inset-0 z-[195] flex items-start justify-center overflow-y-auto p-4 py-8"
      role="dialog"
      aria-modal
      aria-labelledby="survey-prompt-title"
    >
      <div
        className="absolute inset-0 backdrop-blur-[2px]"
        style={{ background: "var(--modal-backdrop)" }}
        onClick={close}
      />
      <div className="relative z-10 w-full max-w-md rounded-xl border border-card-border bg-card p-5 shadow-2xl">
        <h2 id="survey-prompt-title" className="text-heading font-semibold text-foreground">
          Player survey
        </h2>
        <p className="mt-2 text-body text-muted">
          Share your feedback on the current iteration of A House Divided. It only takes a few
          minutes.
        </p>
        <p className="mt-2 text-body-sm text-muted">You can also find this later in your Inbox.</p>
        <div className="mt-5 flex items-center justify-between gap-3">
          <Button variant="ghost" onClick={close}>
            Not now
          </Button>
          <Link
            href="/survey"
            onClick={close}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-primary px-3.5 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Take survey
          </Link>
        </div>
      </div>
    </div>
  );
}
