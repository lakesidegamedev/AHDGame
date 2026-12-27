"use client";

import dynamic from "next/dynamic";
import { usePlayerSurvey } from "@/lib/analytics/playerSurvey";

const SurveyPromptGate = dynamic(
  () => import("@/components/survey/SurveyPromptGate").then((m) => m.SurveyPromptGate),
  { ssr: false }
);

/**
 * Isolated behind a dynamic import so DeferredShellOverlays never pulls
 * playerSurvey or posthogClient into the eager shell chunk.
 */
export function SurveyPromptGateWatcher() {
  const snapshot = usePlayerSurvey(true);
  return snapshot.status === "ready" ? <SurveyPromptGate /> : null;
}
