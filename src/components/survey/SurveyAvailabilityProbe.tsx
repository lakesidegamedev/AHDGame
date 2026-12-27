"use client";

import { useEffect } from "react";
import { usePlayerSurvey } from "@/lib/analytics/playerSurvey";

/**
 * Dynamically mounted probe so NavbarWrapper can observe survey availability
 * without statically importing playerSurvey or posthogClient into the shell chunk.
 */
export function SurveyAvailabilityProbe({ onChange }: { onChange: (available: boolean) => void }) {
  const snapshot = usePlayerSurvey(true);
  const available = snapshot.status === "ready";
  useEffect(() => {
    onChange(available);
    return () => onChange(false);
  }, [available, onChange]);
  return null;
}
