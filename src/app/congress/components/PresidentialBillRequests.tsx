"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

export interface PresidentialRequest {
  id: string;
  title: string;
  summary: string;
  presidentName: string;
  status: "open" | "sponsored";
  billId: string | null;
  sponsorName: string | null;
}
export function PresidentialBillRequests({
  canCreate = false,
  onSponsor,
  revision = 0,
}: {
  canCreate?: boolean;
  onSponsor?: (request: PresidentialRequest) => void;
  revision?: number;
}) {
  const [requests, setRequests] = useState<PresidentialRequest[]>([]);
  const [nextOpen, setNextOpen] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const load = useCallback(async (before?: string) => {
    try {
      const cursor = before ? `?before=${encodeURIComponent(before)}` : "";
      const res = await fetch(`/api/congress/presidential-bill-requests${cursor}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Could not load requests.");
      const data = await res.json();
      if (!Array.isArray(data.requests)) throw new Error("Invalid request list.");
      const page: PresidentialRequest[] = data.requests;
      setRequests((current) =>
        before
          ? [
              ...current.filter((r) => r.status === "open"),
              ...page,
              ...current.filter((r) => r.status === "sponsored"),
            ]
          : page
      );
      setNextOpen(typeof data.nextOpen === "string" ? data.nextOpen : null);
    } catch {
      setError("Could not load requests.");
    }
  }, []);
  useEffect(() => {
    void revision;
    void load();
  }, [load, revision]);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/congress/presidential-bill-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, summary }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not submit request.");
      setTitle("");
      setSummary("");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not submit request.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <section
      aria-label="Presidential bill requests"
      className="space-y-3 rounded-xl border border-card-border bg-card p-4"
    >
      <h2 className="font-semibold text-foreground">Presidential bill requests</h2>
      <p className="text-body-sm text-muted">
        The President may ask Congress to introduce legislation. A member must choose to sponsor it
        through the normal bill process.
      </p>
      {canCreate && (
        <form onSubmit={submit} className="space-y-2">
          <label className="block text-body-sm">
            Title
            <input
              className="block w-full rounded border border-card-border bg-background p-2"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              required
            />
          </label>
          <label className="block text-body-sm">
            Request
            <textarea
              className="block w-full rounded border border-card-border bg-background p-2"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              maxLength={2000}
              required
            />
          </label>
          <button
            type="submit"
            disabled={saving}
            className="rounded border border-card-border px-3 py-2"
          >
            {saving ? "Submitting…" : "Request legislation"}
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-error">
          {error}
        </p>
      )}
      {requests.length === 0 ? (
        <p className="text-body-sm text-muted">No requests yet.</p>
      ) : (
        <ul className="divide-y divide-card-border">
          {requests.map((r) => (
            <li key={r.id} className="space-y-1 py-2">
              <p className="font-medium">{r.title}</p>
              <p className="whitespace-pre-wrap text-body-sm">{r.summary}</p>
              <p className="text-body-sm text-muted">
                Requested by {r.presidentName} ·{" "}
                {r.status === "open"
                  ? "Awaiting a sponsor"
                  : `Sponsored by ${r.sponsorName ?? "a member of Congress"}`}
              </p>
              {r.billId && (
                <Link className="text-primary underline" href={`/congress/bills/${r.billId}`}>
                  View bill
                </Link>
              )}
              {r.status === "open" && onSponsor && (
                <button
                  type="button"
                  className="rounded border border-card-border px-3 py-1 text-body-sm"
                  onClick={() => onSponsor(r)}
                >
                  Sponsor request
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {nextOpen && (
        <button
          type="button"
          disabled={loadingMore}
          className="rounded border border-card-border px-3 py-1 text-body-sm"
          onClick={async () => {
            setLoadingMore(true);
            await load(nextOpen);
            setLoadingMore(false);
          }}
        >
          {loadingMore ? "Loading…" : "Show more open requests"}
        </button>
      )}
    </section>
  );
}
