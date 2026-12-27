"use client";

import { InlineError } from "@/components/ui/InlineError";
import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { GameMonthTime } from "@/components/time/GameMonthTime";
import { PARTY_SECTION_HEADING_CLASS } from "@/components/party/partyPageStyles";
import { apiErrorText } from "@/lib/errors/catalog";

/**
 * Recent activity feed - a single chronological view of treasury and slate
 * events for this party. Each row starts with a plain type label naming
 * the tab that hosts the relevant detail.
 */

interface FeedItem {
  id: string;
  type: "treasury" | "slate";
  createdAt: string;
  summary: string;
  detail?: string;
  link?: { tab: string };
}

interface FeedResponse {
  items: FeedItem[];
  nextBefore: string | null;
}

const TYPE_LABEL: Record<FeedItem["type"], string> = {
  treasury: "Treasury",
  slate: "Slate",
};

interface Props {
  countryCode: string;
  partyId: string;
}

export function RecentActivityCard({ countryCode, partyId }: Props) {
  const [items, setItems] = useState<FeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/country/${countryCode}/parties/${partyId}/activity-feed?limit=20`,
          { cache: "no-store" }
        );
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(apiErrorText(body, `Failed to load feed (${res.status})`));
        }
        const json = (await res.json()) as FeedResponse;
        if (!cancelled) setItems(json.items);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load feed");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [countryCode, partyId]);

  return (
    <section className="min-w-0 space-y-4">
      <div>
        <h2 className={PARTY_SECTION_HEADING_CLASS}>Recent activity</h2>
        <p className="mt-1 text-body text-muted">
          Latest treasury and slate events for this party.
        </p>
      </div>

      {loading && (
        <div className="min-h-[9rem] divide-y divide-card-border">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-3 py-2">
              <Skeleton className="h-4 w-14 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                <Skeleton className="h-3.5 w-3/4" />
                <Skeleton className="h-2.5 w-1/2" />
              </div>
              <Skeleton className="h-2.5 w-12 shrink-0" />
            </div>
          ))}
        </div>
      )}
      <InlineError error={error} className="text-body-sm text-error" />

      {!loading && !error && items.length === 0 && (
        <p className="text-body text-muted">No activity in the last few turns.</p>
      )}

      {items.length > 0 && (
        <ul className="divide-y divide-card-border border-y border-card-border">
          {items.map((item) => (
            <li key={item.id} className="flex items-baseline gap-3 py-2.5 text-body">
              <span className="w-16 shrink-0 text-body-sm text-muted">{TYPE_LABEL[item.type]}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-foreground">{item.summary}</p>
                {item.detail && <p className="truncate text-body-sm text-muted">{item.detail}</p>}
              </div>
              <GameMonthTime value={item.createdAt} className="shrink-0 text-body-sm text-muted" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
