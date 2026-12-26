"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiErrorText } from "@/lib/errors/catalog";
import type { BasingAgreement, BaseDomain } from "@/lib/navair/rules/supply";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

const SELECT_CLASS =
  "ml-2 rounded-lg border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground focus:border-primary/60 focus:outline-none";

export function BasingAccess({
  country,
  positionId,
  agreements,
  countries,
}: {
  country: string;
  positionId: string;
  agreements: BasingAgreement[];
  countries: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const [guest, setGuest] = useState(countries[0]?.id ?? "");
  const [domain, setDomain] = useState<BaseDomain>("naval");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function act(
    host: string,
    guest: string,
    domain: BaseDomain,
    action: "offer" | "accept" | "revoke"
  ) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/country/${country}/executive/cabinet/${positionId}/navair/basing`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ host, guest, domain, action }),
        }
      );
      const body = await response.json();
      if (!response.ok) throw new Error(apiErrorText(body, "Basing access was refused."));
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach the ministry.");
    } finally {
      setBusy(false);
    }
  }
  const name = (id: string) => countries.find((c) => c.id === id)?.name ?? id;
  return (
    <Card className="mt-6 text-body">
      <h2 className="text-body-lg font-semibold text-foreground">Friendly-base access</h2>
      <p className="mt-1 text-body-sm text-muted">
        Offer access to your home-region ports or airbases. The other nation must accept. Either
        nation can revoke access, and access stops applying while the nations are at war. Active
        agreements apply from the next turn. Port capacity is shared.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label className="text-body-sm text-muted">
          Guest nation
          <select
            aria-label="Guest nation"
            value={guest}
            onChange={(e) => setGuest(e.target.value)}
            className={SELECT_CLASS}
          >
            {countries.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-body-sm text-muted">
          Service
          <select
            aria-label="Basing service"
            value={domain}
            onChange={(e) => setDomain(e.target.value as BaseDomain)}
            className={SELECT_CLASS}
          >
            <option value="naval">Naval ports</option>
            <option value="air">Airbases</option>
          </select>
        </label>
        <Button
          disabled={busy || !guest}
          onClick={() => act(country, guest, domain, "offer")}
          variant="primary"
          size="md"
        >
          Offer access
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-body-sm text-error">
          {error}
        </p>
      )}
      <ul className="mt-3 space-y-2">
        {agreements
          .filter((a) => a.status !== "revoked")
          .map((a) => (
            <li
              key={a._id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-card-border bg-background/50 px-3 py-2 text-body-sm"
            >
              <span className="text-foreground">
                {name(a.host)} hosts {name(a.guest)} ({a.domain}, {a.status})
              </span>
              <div className="flex items-center gap-2">
                {a.status === "offered" && a.guest === country && (
                  <Button
                    disabled={busy}
                    onClick={() => act(a.host, a.guest, a.domain, "accept")}
                    variant="secondary"
                    size="sm"
                  >
                    Accept
                  </Button>
                )}
                <Button
                  disabled={busy}
                  onClick={() => act(a.host, a.guest, a.domain, "revoke")}
                  variant="ghost"
                  size="sm"
                >
                  {a.status === "offered" ? "Cancel / decline" : "Revoke"}
                </Button>
              </div>
            </li>
          ))}
      </ul>
    </Card>
  );
}
