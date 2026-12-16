"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchJson } from "@/lib/observability/fetchJson";
import type { ProspectingSurveyRow } from "@/components/extraction/types";

interface UseProspectingSurveysArgs {
  stateId?: string | null;
  corporationId?: string | null;
  countryId?: string | null;
  /** Also fetch the signed-in viewer's own surveys across all states and roles. */
  includeMine?: boolean;
  /** Skip fetching (e.g. flag off). */
  enabled?: boolean;
}

/**
 * Fetches active + recent prospecting surveys for a scope via
 * GET /api/prospecting?stateId=&corporationId=&countryId=&includeMine=.
 */
export function useProspectingSurveys({
  stateId,
  corporationId,
  countryId,
  includeMine = false,
  enabled = true,
}: UseProspectingSurveysArgs) {
  const [surveys, setSurveys] = useState<ProspectingSurveyRow[]>([]);
  const [mySurveys, setMySurveys] = useState<ProspectingSurveyRow[]>([]);
  const [currentTurn, setCurrentTurn] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      const params = new URLSearchParams();
      if (stateId) params.set("stateId", stateId);
      if (corporationId) params.set("corporationId", corporationId);
      if (countryId) params.set("countryId", countryId);
      if (includeMine) params.set("includeMine", "1");

      try {
        const data = await fetchJson<{
          active?: ProspectingSurveyRow[];
          resolved?: ProspectingSurveyRow[];
          currentTurn?: number;
          mine?: {
            active?: ProspectingSurveyRow[];
            resolved?: ProspectingSurveyRow[];
          };
        }>(`/api/prospecting?${params.toString()}`, {
          feature: "extraction:prospecting-surveys",
          cache: "no-store",
        });
        if (!cancelled) {
          setSurveys([...(data.active ?? []), ...(data.resolved ?? [])]);
          setMySurveys([...(data.mine?.active ?? []), ...(data.mine?.resolved ?? [])]);
          setCurrentTurn(typeof data.currentTurn === "number" ? data.currentTurn : null);
        }
      } catch {
        if (!cancelled) {
          setSurveys([]);
          setMySurveys([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [stateId, corporationId, countryId, includeMine, enabled, refreshKey]);

  return { surveys, mySurveys, currentTurn, loading: enabled ? loading : false, refresh };
}
