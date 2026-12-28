/**
 * UK manifesto authoring bar during the Commons campaign window.
 *
 * Party leaders pick up to 3 pledges from the curated catalog and save/lock
 * them for the election. Non-leaders and locked manifestos render read-only.
 * The vote-share effect is gated separately by UK_MANIFESTO_VOTE_EFFECT, so
 * this is safe to surface before the effect is on.
 */
"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState } from "react";
import type { CountryManifestos } from "@/hooks/useCountryManifestos";

/**
 * `data` is the whole page's manifesto batch, fetched once by
 * `useCountryManifestos`. This bar used to fetch its own election on mount,
 * which turned one elections page into a request per contested race (19% of
 * all logged API traffic on live). Saving and locking still go to this
 * election's own endpoint, because those really are per-election.
 */
export function ManifestoFlavorBar({
  countryCode,
  electionId,
  data,
  authoringClosed = false,
}: {
  countryCode: string;
  electionId: string;
  data: CountryManifestos | null;
  authoringClosed?: boolean;
}) {
  const endpoint = `/api/country/${countryCode}/elections/${electionId}/manifesto`;
  const manifesto = data?.manifestos[electionId] ?? null;
  const [selected, setSelected] = useState<string[]>([]);
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Seed the editing state from this election's slice once the batch lands.
  useEffect(() => {
    setSelected(manifesto?.pledges ?? []);
    setLocked(Boolean(manifesto?.locked));
  }, [manifesto]);

  const maxPledges = data?.pledgeCount ?? 3;

  const toggle = useCallback(
    (id: string) => {
      if (locked || authoringClosed) return;
      setSelected((prev) => {
        if (prev.includes(id)) return prev.filter((p) => p !== id);
        if (prev.length >= maxPledges) return prev;
        return [...prev, id];
      });
    },
    [locked, authoringClosed, maxPledges]
  );

  const submit = useCallback(
    async (action: "save" | "lock") => {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pledges: selected, action }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(apiErrorText(json, "Could not save manifesto"));
          return;
        }
        if (action === "lock") setLocked(true);
      } finally {
        setBusy(false);
      }
    },
    [endpoint, selected]
  );

  // Nothing to show until we know the viewer's role.
  if (!data) return null;
  const announced =
    data.published?.[electionId]?.filter(({ partyId }) => partyId !== data.party?.id) ?? [];
  const pledgeLabels = new Map(data.catalog.map(({ id, label }) => [id, label]));
  const publishedPledges = announced.length ? (
    <dl className="space-y-2 text-body-sm">
      {announced.map(({ partyId, partyName, pledges }) => (
        <div key={partyId}>
          <dt className="font-semibold text-foreground">{partyName}</dt>
          <dd className="text-muted">
            {pledges
              .map((pledge) => pledgeLabels.get(pledge))
              .filter(Boolean)
              .join(" · ")}
          </dd>
        </div>
      ))}
    </dl>
  ) : null;

  const record = data.governingRecord;
  const recordPanel = record ? (
    <div className="space-y-1 border-t border-card-border pt-3 text-body-sm">
      <p className="font-semibold text-foreground">
        {record.partyName} kept {record.kept} of {record.total} pledges from the last election
      </p>
      <ul className="text-muted">
        {record.pledges.map(({ id, kept }) => (
          <li key={id}>
            {kept ? "In force" : "Not delivered"}: {pledgeLabels.get(id) ?? id}
          </li>
        ))}
      </ul>
      <p className="text-muted">
        {record.voteLossPct > 0
          ? `Undelivered pledges reduce the party's appeal by ${record.voteLossPct}% at the next election. Passing them into law before polling day removes the loss.`
          : "Every pledge is in force, so the party faces no loss at the next election."}
      </p>
    </div>
  ) : null;

  if (!data.isPartyLeader) {
    if (data.published && !publishedPledges && !recordPanel) return null;
    return (
      <div className="rounded-2xl border border-card-border bg-card p-5 shadow-card">
        <h3 className="text-body-lg font-semibold text-muted">Election manifesto</h3>
        <div className="mt-2">
          {publishedPledges ?? (
            <p className="text-body-sm text-muted">
              Only the party leader sets the manifesto for this campaign.
            </p>
          )}
        </div>
        {recordPanel && <div className="mt-3">{recordPanel}</div>}
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-card-border bg-card p-5 shadow-card space-y-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-body-lg font-semibold text-muted">Election manifesto</h3>
        {data.party?.name ? (
          <span className="text-body-sm font-medium text-foreground">{data.party.name}</span>
        ) : null}
      </div>

      <div className="flex items-center justify-between">
        <p className="text-body-sm text-muted">
          {locked
            ? "Manifesto locked for this campaign."
            : authoringClosed
              ? "Manifesto filing has closed for this campaign."
              : "Choose the pledges you'll run on. Keeping them rewards you; breaking them costs you."}
        </p>
        <div className="ml-3 flex shrink-0 items-center gap-1" aria-hidden>
          {Array.from({ length: maxPledges }).map((_, i) => (
            <span
              key={i}
              className={`h-2 w-2 rounded-full ${
                i < selected.length ? "bg-foreground" : "bg-card-muted ring-1 ring-card-border"
              }`}
            />
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        {data.catalog.map((entry) => {
          const active = selected.includes(entry.id);
          const disabled = locked || authoringClosed || (!active && selected.length >= maxPledges);
          return (
            <button
              key={entry.id}
              type="button"
              disabled={disabled}
              onClick={() => toggle(entry.id)}
              title={entry.blurb}
              className={`flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-body-sm transition-colors ${
                active
                  ? "border-foreground/60 bg-foreground/10 text-foreground"
                  : "border-card-border text-muted hover:border-foreground/40 hover:text-foreground"
              } ${disabled && !active ? "opacity-40" : ""}`}
            >
              <span className="flex items-center gap-2">
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded-full border text-body-sm ${
                    active
                      ? "border-foreground bg-foreground text-background"
                      : "border-card-border"
                  }`}
                >
                  {active ? "✓" : ""}
                </span>
                {entry.label}
              </span>
              <span className="shrink-0 text-body-sm uppercase tracking-wide text-muted">
                {entry.policyDomain}
              </span>
            </button>
          );
        })}
      </div>

      {error ? <p className="text-body-sm text-danger">{error}</p> : null}
      {publishedPledges}
      {recordPanel}

      {!locked && !authoringClosed && (
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => submit("save")}
            className="rounded border border-card-border px-3 py-1.5 text-body-sm text-muted hover:text-foreground disabled:opacity-50"
          >
            Save draft
          </button>
          <button
            type="button"
            disabled={busy || selected.length !== maxPledges}
            onClick={() => submit("lock")}
            className="rounded border border-foreground bg-foreground px-3 py-1.5 text-body-sm text-background disabled:opacity-50"
            title={
              selected.length !== maxPledges
                ? `Pick ${maxPledges} pledges to lock`
                : "Lock this manifesto for the campaign"
            }
          >
            Lock in
          </button>
          <span className="text-body-sm text-muted">
            {selected.length} of {maxPledges} chosen
          </span>
        </div>
      )}
    </div>
  );
}
