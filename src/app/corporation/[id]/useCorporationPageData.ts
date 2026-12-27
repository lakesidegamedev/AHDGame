"use client";

import { useEffect, useState } from "react";
import { fetchJson } from "@/lib/observability/fetchJson";
import type { NationalizationStatus } from "@/components/corporation/NationalizationStatusCard";
import type { OpenVote } from "@/components/corporation/overview/VoteDocket";

/**
 * Secondary data the corporation page body needs from its own endpoints.
 *
 * Driven by summary hints folded into GET /api/corporations/[id] so most
 * visits skip /nationalization-status and /votes?status=open altogether.
 * `openVotes` stays initialized to `[]` (never `undefined`) so OverviewTab
 * does not run its fallback fetch when openVotesCount is 0.
 */
export function useCorporationPageData(
  corpId: string,
  /** Only the Overview tab draws the docket; every tab draws the status strip. */
  wantsOpenVotes: boolean,
  hasNationalizationStatus?: boolean,
  openVotesCount?: number
): {
  /** Null until the answer lands or when the corporation has no nationalization status. */
  nationalizationStatus: NationalizationStatus | null;
  /** Empty until the answer lands or when there are no open votes. */
  openVotes: OpenVote[];
} {
  const [nationalizationStatus, setNationalizationStatus] = useState<NationalizationStatus | null>(
    null
  );
  const [openVotes, setOpenVotes] = useState<OpenVote[]>([]);

  useEffect(() => {
    if (hasNationalizationStatus !== true) return;
    let cancelled = false;
    fetchJson<NationalizationStatus>(`/api/corporations/${corpId}/nationalization-status`, {
      feature: "nationalization-status",
    })
      .then((status) => {
        if (!cancelled) setNationalizationStatus(status);
      })
      // fetchJson has already reported the failure; the strip just stays hidden.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [corpId, hasNationalizationStatus]);

  useEffect(() => {
    if (!wantsOpenVotes || (openVotesCount ?? 0) <= 0) return;
    let cancelled = false;
    fetchJson<unknown>(`/api/corporations/${corpId}/votes?status=open`, {
      feature: "corp-open-votes",
    })
      .then((data) => {
        if (!cancelled) setOpenVotes(Array.isArray(data) ? (data as OpenVote[]) : []);
      })
      // fetchJson has already reported the failure; the docket just stays empty.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [corpId, wantsOpenVotes, openVotesCount]);

  return { nationalizationStatus, openVotes };
}
