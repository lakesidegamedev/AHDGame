"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { PublicCaucusOverview } from "@/lib/caucus/publicOverview";
import { partyUrl } from "@/lib/urls";

export function PublicCaucusesTab({
  countryCode,
  partyId,
  selectedSlug,
}: {
  countryCode: string;
  partyId: string;
  selectedSlug: string | null;
}) {
  const root = `/api/country/${countryCode}/parties/${partyId}/caucus-overview`;
  const url = selectedSlug ? `${root}?caucus=${encodeURIComponent(selectedSlug)}` : root;
  const baseHref = `${partyUrl(countryCode, partyId)}?tab=caucuses`;
  const [response, setResponse] = useState<{
    url: string;
    data: PublicCaucusOverview | null;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error("Caucus overview unavailable");
        const data = (await res.json()) as PublicCaucusOverview;
        if (!controller.signal.aborted) setResponse({ url, data });
      } catch {
        if (!controller.signal.aborted) setResponse({ url, data: null });
      }
    }
    void load();
    return () => controller.abort();
  }, [url]);

  if (response?.url !== url)
    return (
      <p role="status" className="text-muted">
        Loading caucuses…
      </p>
    );
  if (!response.data)
    return (
      <p role="alert" className="text-error">
        Could not load caucuses.
      </p>
    );
  const { caucuses, selected } = response.data;
  if (!caucuses.length) return <p className="text-muted">This party has no caucuses yet.</p>;

  return (
    <div className="space-y-4">
      <nav aria-label="Party caucuses" className="flex flex-wrap gap-2">
        {caucuses.map((caucus) => (
          <Link
            key={caucus.slug}
            href={`${baseHref}&caucus=${encodeURIComponent(caucus.slug)}`}
            aria-current={selected?.slug === caucus.slug ? "page" : undefined}
            className="flex items-center gap-2 rounded-lg border border-card-border bg-card px-3 py-2 font-semibold text-foreground aria-[current=page]:border-primary"
          >
            {caucus.logoUrl && (
              <img src={caucus.logoUrl} alt="" className="h-8 w-8 object-contain" />
            )}
            {caucus.name}
          </Link>
        ))}
      </nav>
      {selected && (
        <section className="rounded-2xl border border-card-border bg-card p-5">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-2">
              <h2 className="text-heading font-bold">{selected.name}</h2>
              <p className="text-body-sm text-muted">Chair {selected.chairName ?? "Vacant"}</p>
              {selected.viceChairName && (
                <p className="text-body-sm text-muted">Vice chair {selected.viceChairName}</p>
              )}
            </div>
            {selected.logoUrl && (
              <img
                src={selected.logoUrl}
                alt={`${selected.name} logo`}
                className="h-20 w-20 shrink-0 rounded-lg object-contain sm:h-28 sm:w-28"
              />
            )}
          </div>
          <h3 className="mb-2 mt-5 font-semibold">Policy positions</h3>
          {selected.positions.length ? (
            <dl className="divide-y divide-card-border">
              {selected.positions.map((position) => (
                <div key={position.id} className="flex flex-wrap gap-x-3 py-2">
                  <dt className="font-medium">{position.topic}</dt>
                  <dd className="text-muted">{position.stance}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-muted">No policy positions published.</p>
          )}
        </section>
      )}
    </div>
  );
}
