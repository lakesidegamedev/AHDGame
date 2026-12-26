"use client";

import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/lib/ui/numbers";

type Offer = {
  id: string;
  parentName: string;
  expiresTurn: number;
  sites: { id: string; name: string; loanOutstanding?: number; loanCurrency?: string }[];
};

export default function SubsidiarySectorTransferOffer({ corpId }: { corpId: string }) {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const url = `/api/corporations/${encodeURIComponent(corpId)}/subsidiary/sector-transfer`;
  const refresh = useCallback(async () => {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setOffer(data.offer);
    } catch {
      setError("Could not load subsidiary transfer offers.");
    }
  }, [url]);
  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(timer);
  }, [refresh]);
  async function respond(accept: boolean) {
    if (!offer) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ offerId: offer.id, accept }),
      });
      const result = await response.json();
      if (!response.ok) setError(result.error || "Could not respond to the offer.");
      else setOffer(null);
    } catch {
      setError("Could not respond to the offer.");
    } finally {
      setBusy(false);
    }
  }
  if (!offer && !error) return null;
  return (
    <section className="space-y-2 rounded border border-card-border p-4">
      <h3 className="font-semibold">Subsidiary site transfer</h3>
      {offer && (
        <>
          <p>
            {offer.parentName} proposes transferring these sites to your company. Expires after turn{" "}
            {offer.expiresTurn}.
          </p>
          <ul className="list-disc pl-5">
            {offer.sites.map((site) => (
              <li key={site.id}>
                {site.name}
                {site.loanOutstanding != null &&
                  ` — construction loan up to ${formatMoney(site.loanOutstanding, { symbol: "" })} ${site.loanCurrency ?? ""}`}
              </li>
            ))}
          </ul>
          <p className="text-body-sm text-muted">
            If a site, loan, CEO or ownership changes, a new offer may be required.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void respond(true)}
              className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              Accept
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void respond(false)}
              className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm disabled:opacity-50"
            >
              Decline
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      )}
    </section>
  );
}
