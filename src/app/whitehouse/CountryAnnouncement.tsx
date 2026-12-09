"use client";

import { useEffect, useState } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import { apiErrorText } from "@/lib/errors/catalog";

const TITLE_MAX_LENGTH = 120;
const MESSAGE_MAX_LENGTH = 2000;

export function CountryAnnouncement({
  countryId,
  authorized = false,
}: {
  countryId: CountryId;
  /** Caller already verified the viewer is the sitting head of government. */
  authorized?: boolean;
}) {
  const [fetchedAllowed, setFetchedAllowed] = useState(false);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const url = `/api/country/${countryId.toLowerCase()}/executive/announcements`;

  useEffect(() => {
    if (authorized) return;
    let active = true;
    fetch(url, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active) setFetchedAllowed(data?.allowed === true);
      })
      .catch(() => {
        if (active) setFetchedAllowed(false);
      });
    return () => {
      active = false;
    };
  }, [url, authorized]);

  if (!authorized && !fetchedAllowed) return null;

  const canSubmit = !busy && title.trim().length > 0 && message.trim().length > 0;

  return (
    <section
      className="rounded-xl border border-card-border bg-card p-5"
      aria-label="Country announcement"
    >
      <div>
        <h2 className="font-semibold text-foreground">Country announcement</h2>
        <p className="mt-0.5 text-body-sm text-muted">
          Send an in-game notification to players in your country. Available once every 12 hours.
        </p>
      </div>
      <form
        className="mt-4 space-y-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canSubmit) return;
          setBusy(true);
          setStatus(null);
          try {
            const response = await fetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title: title.trim(), message: message.trim() }),
            });
            if (response.ok) {
              setTitle("");
              setMessage("");
              setStatus({ kind: "success", text: "Announcement sent." });
            } else {
              const data = await response.json().catch(() => ({}));
              setStatus({
                kind: "error",
                text: apiErrorText(data, "Could not send announcement."),
              });
            }
          } catch {
            setStatus({ kind: "error", text: "Could not send announcement." });
          } finally {
            setBusy(false);
          }
        }}
      >
        <div>
          <div className="mb-1 flex items-center justify-between text-body-sm text-muted">
            <label htmlFor="country-announcement-title">Title</label>
            <span className="tabular-nums">
              {title.length}/{TITLE_MAX_LENGTH}
            </span>
          </div>
          <input
            id="country-announcement-title"
            className="block w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Brief headline for citizens"
            required
            maxLength={TITLE_MAX_LENGTH}
            disabled={busy}
          />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between text-body-sm text-muted">
            <label htmlFor="country-announcement-message">Message</label>
            <span className="tabular-nums">
              {message.length}/{MESSAGE_MAX_LENGTH}
            </span>
          </div>
          <textarea
            id="country-announcement-message"
            className="block w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="Write the message delivered to players in your country..."
            rows={4}
            required
            maxLength={MESSAGE_MAX_LENGTH}
            disabled={busy}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <button
            className="rounded-lg bg-primary px-3 py-1.5 text-body font-medium text-primary-foreground hover:bg-primary/80 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
            disabled={!canSubmit}
            type="submit"
          >
            {busy ? "Sending..." : "Send announcement"}
          </button>
          {status && (
            <p
              role="status"
              className={`text-body-sm font-medium ${
                status.kind === "success" ? "text-success" : "text-error"
              }`}
            >
              {status.text}
            </p>
          )}
        </div>
      </form>
    </section>
  );
}
