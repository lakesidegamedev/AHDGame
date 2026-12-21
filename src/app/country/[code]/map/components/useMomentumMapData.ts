"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { MomentumMapResponse } from "@/lib/map/momentumService";
import { fetchJson } from "@/lib/observability/fetchJson";
import {
  deriveMomentumMapView,
  type MomentumDerivedView,
  type MomentumFilterState,
  type MomentumStageFilter,
} from "./momentumMapModel";

interface MomentumFetchState {
  requestKey: string;
  countryId: string;
  status: "ready" | "error";
  response: MomentumMapResponse | null;
}

export interface UseMomentumMapDataResult {
  status: "idle" | "loading" | "ready" | "error";
  filter: MomentumFilterState;
  setElectionType: (electionType: string) => void;
  setStage: (stage: MomentumStageFilter) => void;
  setPartyId: (partyId: string) => void;
  retry: () => void;
  derived: MomentumDerivedView;
}

export function useMomentumMapData(
  mode: string,
  countryId: string,
  regionIds: ReadonlyArray<{ id: string; name: string }>
): UseMomentumMapDataResult {
  const [fetchState, setFetchState] = useState<MomentumFetchState>({
    requestKey: "",
    countryId: "",
    status: "ready",
    response: null,
  });
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState<MomentumFilterState>({
    electionType: "",
    stage: "all",
    partyId: "",
  });

  const requestKey = `${countryId}:${attempt}`;

  const retry = useCallback(() => {
    setAttempt((a) => a + 1);
  }, []);

  useEffect(() => {
    if (mode !== "momentum") return;
    const controller = new AbortController();

    fetchJson<MomentumMapResponse>(
      `/api/map/overview?countryId=${encodeURIComponent(countryId)}&mode=momentum`,
      {
        feature: "country-map-momentum",
        signal: controller.signal,
      }
    )
      .then((response) => {
        if (!controller.signal.aborted) {
          setFetchState({ requestKey, countryId, status: "ready", response });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setFetchState({
            requestKey,
            countryId,
            status: error instanceof Error ? "error" : "error",
            response: null,
          });
        }
      });

    return () => controller.abort();
  }, [countryId, mode, requestKey]);

  const status: UseMomentumMapDataResult["status"] =
    mode !== "momentum"
      ? "idle"
      : fetchState.requestKey !== requestKey
        ? "loading"
        : fetchState.status;

  const activeResponse =
    mode === "momentum" && fetchState.countryId === countryId && fetchState.status === "ready"
      ? fetchState.response
      : null;

  const derived = useMemo(
    () =>
      deriveMomentumMapView(
        activeResponse,
        filter,
        regionIds,
        status === "loading"
          ? "Loading momentum..."
          : status === "error"
            ? "Momentum data unavailable"
            : "No active races"
      ),
    [activeResponse, filter, regionIds, status]
  );

  const setElectionType = useCallback((electionType: string) => {
    setFilter({ electionType, stage: "all", partyId: "" });
  }, []);

  const setStage = useCallback((stage: MomentumStageFilter) => {
    setFilter((prev) => ({ ...prev, stage, partyId: stage === "primary" ? prev.partyId : "" }));
  }, []);

  const setPartyId = useCallback((partyId: string) => {
    setFilter((prev) => ({ ...prev, partyId }));
  }, []);

  return {
    status,
    filter: derived.resolvedFilter,
    setElectionType,
    setStage,
    setPartyId,
    retry,
    derived,
  };
}
