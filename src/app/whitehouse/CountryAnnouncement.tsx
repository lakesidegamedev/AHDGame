"use client";

import { useEffect, useState } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";

export function CountryAnnouncement({ countryId }: { countryId: CountryId }) {
  const [allowed, setAllowed] = useState(false);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const url = `/api/country/${countryId.toLowerCase()}/executive/announcements`;
  useEffect(() => {
    let active = true;
    fetch(url, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active) setAllowed(data?.allowed === true);
      })
      .catch((error: unknown) => {
        console.error("Could not load announcement access", error);
      });
    return () => {
      active = false;
    };
  }, [url]);
  if (!allowed) return null;
  return (
    <section className="my-4 rounded-lg border border-card-border p-4">
      <h2 className="text-lg font-semibold">Country announcement</h2>
      <p className="text-sm">
        Send a notification to players in your country. You can send one every 12 hours.
      </p>
      <form
        className="mt-3 space-y-3"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setStatus("");
          try {
            const response = await fetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title, message }),
            });
            if (response.ok) {
              setTitle("");
              setMessage("");
              setStatus("Announcement sent.");
            } else {
              const data = await response.json();
              setStatus(data.error ?? "Could not send announcement.");
            }
          } catch {
            setStatus("Could not send announcement.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="block">
          Title
          <input
            className="block w-full rounded border border-card-border bg-transparent p-2"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            required
            maxLength={120}
          />
        </label>
        <label className="block">
          Message
          <textarea
            className="block w-full rounded border border-card-border bg-transparent p-2"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            required
            maxLength={2000}
          />
        </label>
        <button
          className="rounded border border-card-border px-4 py-2"
          disabled={busy}
          type="submit"
        >
          {busy ? "Sending..." : "Send announcement"}
        </button>
        {status && <p role="status">{status}</p>}
      </form>
    </section>
  );
}
