"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { Survey } from "posthog-js";
import { CONSENT_EVENT, CONSENT_RESET_EVENT, getStoredConsent } from "@/components/CookieConsent";
import { COOKIE_CONSENT_KEY } from "./storageKeys";
import { useOptionalAuthMe } from "@/contexts/AuthDataContext";
import { markSurveyPromptNotificationSeen } from "@/lib/notifications/surveyPrompt";
import { getPostHogClient } from "./posthogClient";
import {
  answeredQuestionCount,
  buildSurveyDismissedProperties,
  buildSurveyEventBase,
  buildSurveySentProperties,
  markSurveySeenLocally,
  selectActiveApiSurvey,
  type PlayerSurveyAnswers,
} from "./playerSurveyModel";

export type PlayerSurveyStatus = "loading" | "unavailable" | "none" | "ready";

export interface PlayerSurveySnapshot {
  status: PlayerSurveyStatus;
  survey: Survey | null;
}

type PostHogClient = NonNullable<Awaited<ReturnType<typeof getPostHogClient>>>;

const LOADING: PlayerSurveySnapshot = { status: "loading", survey: null };
const UNAVAILABLE: PlayerSurveySnapshot = { status: "unavailable", survey: null };
const NONE: PlayerSurveySnapshot = { status: "none", survey: null };

let snapshot: PlayerSurveySnapshot = LOADING;
const listeners = new Set<() => void>();
let subscriberCount = 0;
let watchedAccountId: string | null = null;
let watchActive = false;
let teardown: (() => void) | null = null;
let currentClient: PostHogClient | null = null;

function emit(next: PlayerSurveySnapshot): void {
  if (snapshot.status === next.status && snapshot.survey?.id === next.survey?.id) return;
  snapshot = next;
  for (const listener of [...listeners]) listener();
}

function subscribeToStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): PlayerSurveySnapshot {
  return snapshot;
}

function getServerSnapshot(): PlayerSurveySnapshot {
  return LOADING;
}

function stopWatch(): void {
  teardown?.();
  teardown = null;
  currentClient = null;
  watchActive = false;
}

function startWatch(): void {
  if (typeof window === "undefined") {
    watchActive = false;
    emit(UNAVAILABLE);
    return;
  }
  watchActive = true;
  let disposed = false;
  let detachClient: (() => void) | null = null;
  let attaching = false;
  const cleanups: (() => void)[] = [];

  const detach = () => {
    detachClient?.();
    detachClient = null;
    attaching = false;
    currentClient = null;
  };

  const attach = () => {
    if (disposed || attaching || detachClient) return;
    if (getStoredConsent() !== "accepted") {
      emit(UNAVAILABLE);
      return;
    }
    attaching = true;
    emit(LOADING);
    void getPostHogClient().then((client) => {
      if (disposed) return;
      attaching = false;
      if (!client || getStoredConsent() !== "accepted") {
        currentClient = null;
        emit(UNAVAILABLE);
        return;
      }
      currentClient = client;
      detachClient = client.onActiveMatchingSurveysChanged((surveys, context) => {
        if (disposed) return;
        if (getStoredConsent() !== "accepted") {
          emit(UNAVAILABLE);
          return;
        }
        if (context && context.isLoaded === false) {
          emit(NONE);
          return;
        }
        const survey = selectActiveApiSurvey(surveys);
        emit(survey ? { status: "ready", survey } : NONE);
      });
    });
  };

  const syncConsent = () => {
    if (disposed) return;
    if (getStoredConsent() !== "accepted") {
      detach();
      emit(UNAVAILABLE);
      return;
    }
    if (!detachClient) attach();
  };

  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === COOKIE_CONSENT_KEY) syncConsent();
  };

  window.addEventListener(CONSENT_EVENT, syncConsent);
  window.addEventListener(CONSENT_RESET_EVENT, syncConsent);
  window.addEventListener("storage", onStorage);
  cleanups.push(() => {
    window.removeEventListener(CONSENT_EVENT, syncConsent);
    window.removeEventListener(CONSENT_RESET_EVENT, syncConsent);
    window.removeEventListener("storage", onStorage);
  });

  teardown = () => {
    disposed = true;
    detach();
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        // Listener cleanup must not block teardown.
      }
    }
  };

  if (getStoredConsent() !== "accepted") {
    emit(UNAVAILABLE);
    return;
  }
  attach();
}

function ensureWatch(accountId: string | null): void {
  if (accountId === watchedAccountId && watchActive) return;
  stopWatch();
  watchedAccountId = accountId;
  if (!accountId) {
    emit(UNAVAILABLE);
    return;
  }
  startWatch();
}

export function usePlayerSurvey(enabled = true): PlayerSurveySnapshot {
  const auth = useOptionalAuthMe();
  const userId = auth?.user?.id ?? null;
  const authLoading = auth?.loading ?? false;

  useEffect(() => {
    if (!enabled) return;
    subscriberCount += 1;
    if (!userId && authLoading) {
      stopWatch();
      watchedAccountId = null;
      emit(LOADING);
    } else {
      ensureWatch(userId);
    }
    return () => {
      subscriberCount = Math.max(0, subscriberCount - 1);
      if (subscriberCount === 0) {
        stopWatch();
        watchedAccountId = null;
        emit(LOADING);
      }
    };
  }, [enabled, userId, authLoading]);

  return useSyncExternalStore(subscribeToStore, getSnapshot, getServerSnapshot);
}

function markSurveySeenInStore(survey: Survey): void {
  markSurveySeenLocally(survey);
  if (snapshot.status === "ready" && snapshot.survey?.id === survey.id) {
    emit(NONE);
  }
}

export async function capturePlayerSurveyShown(survey: Survey): Promise<void> {
  const client = currentClient ?? (await getPostHogClient());
  if (!client || getStoredConsent() !== "accepted") return;
  client.capture("survey shown", buildSurveyEventBase(survey), { send_instantly: true });
}

export async function submitPlayerSurvey(
  survey: Survey,
  answers: PlayerSurveyAnswers,
  submissionId: string
): Promise<void> {
  const client = currentClient ?? (await getPostHogClient());
  if (client && getStoredConsent() === "accepted") {
    client.capture("survey sent", buildSurveySentProperties(survey, answers, submissionId, true), {
      send_instantly: true,
    });
  }
  markSurveySeenInStore(survey);
  markSurveyPromptNotificationSeen(survey.id, survey.current_iteration);
}

export async function dismissPlayerSurvey(
  survey: Survey,
  answers: PlayerSurveyAnswers,
  submissionId: string
): Promise<void> {
  const client = currentClient ?? (await getPostHogClient());
  if (client && getStoredConsent() === "accepted") {
    if (answeredQuestionCount(survey, answers) > 0) {
      client.capture(
        "survey sent",
        buildSurveySentProperties(survey, answers, submissionId, false),
        { send_instantly: true }
      );
    }
    client.capture("survey dismissed", buildSurveyDismissedProperties(survey), {
      send_instantly: true,
    });
  }
  markSurveySeenInStore(survey);
  markSurveyPromptNotificationSeen(survey.id, survey.current_iteration);
}
