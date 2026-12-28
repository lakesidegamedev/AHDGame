"use client";

import { useEffect, useState } from "react";
import {
  OPERATING_SECTOR_CHOICES,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  LICENCE_REVOCATION_NOTICE_TURNS,
  LICENCE_REVOCATION_TURNS,
  LICENCE_SUSPENDED_CAPACITY_PERCENT,
  LICENCE_SUSPENSION_TURNS,
  type BanJustification,
  type LicenceAction,
} from "@/lib/corporations/rules/foreignOperatingLicense";

type Company = { id: string; name: string; ticker: string | null; countryId: string | null };
type Restriction = {
  corporationId: string;
  name: string;
  ticker: string | null;
  sectorType: OperatingSectorType;
  action?: LicenceAction;
  expiresTurn?: number | null;
};
const endpoint = "/api/world/trade/embargoes?view=foreign-operations";

const ACTIONS: Record<LicenceAction, { button: string; standing: string; effect: string }> = {
  restrict: {
    button: "Restrict",
    standing: "no new sites",
    effect: "Blocks new sites until you lift it. Existing sites carry on and may add capacity.",
  },
  suspend: {
    button: "Suspend",
    standing: "suspended",
    effect: `Blocks new sites and holds the company's own sites here to ${LICENCE_SUSPENDED_CAPACITY_PERCENT}% capacity for ${LICENCE_SUSPENSION_TURNS} turns. Local jobs and output fall with it.`,
  },
  revoke: {
    button: "Revoke",
    standing: "revoked",
    effect: `Holds the company's own sites here to ${LICENCE_SUSPENDED_CAPACITY_PERCENT}% capacity for ${LICENCE_REVOCATION_NOTICE_TURNS} turns, then idles them until ${LICENCE_REVOCATION_TURNS} turns are up. The company keeps its sites and may sell them.`,
  },
};

const REASONS: Record<BanJustification, { label: string; needs: string }> = {
  national_security: {
    label: "National security",
    needs: "Stands up if you are at war with, or embargo, the company's home country.",
  },
  sanctions: {
    label: "Sanctions",
    needs: "Stands up if you already embargo the company's home country.",
  },
  antitrust: {
    label: "Competition law",
    needs: "Stands up if the company has an open competition case or a sell-off order.",
  },
  commercial: { label: "Commercial interest", needs: "Always available, at the highest price." },
};

export function ForeignOperationsPanel({
  countryId,
  canAct,
  onUpdate,
}: {
  countryId: CountryId;
  canAct: boolean;
  onUpdate?: () => void;
}) {
  const [rows, setRows] = useState<Restriction[]>([]);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Company[]>([]);
  const [sector, setSector] = useState<OperatingSectorType | "all">("manufacturing");
  const [action, setAction] = useState<LicenceAction>("restrict");
  const [reason, setReason] = useState<BanJustification>("national_security");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = async () => {
    const response = await fetch(`${endpoint}&country=${countryId}`, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load company restrictions.");
    const data = await response.json();
    setRows(data.results);
  };
  useEffect(() => {
    void fetch(`${endpoint}&country=${countryId}`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((data) => setRows(data.results))
      .catch(() => setError("Could not load company restrictions."));
  }, [countryId]);
  useEffect(() => {
    if (query.trim().length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetch(`/api/corporations/search?q=${encodeURIComponent(query.trim())}`, {
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : Promise.reject()))
        .then((data) => setMatches(data.results))
        .catch(() => {
          if (!controller.signal.aborted) setError("Could not search companies.");
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);
  const change = async (
    corporationId: string,
    sectorType: OperatingSectorType | "all",
    enabled: boolean
  ) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          hostCountryId: countryId,
          corporationId,
          sectorType,
          enabled,
          ...(enabled ? { action } : {}),
          ...(enabled && action !== "restrict" ? { justification: reason } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(
          typeof data.error === "string" ? data.error : "Could not update the restriction."
        );
      if (enabled && data.changed === false)
        setNotice("An order at least this strong already stands. Lift it first to change it.");
      else if (data.infamy > 0)
        setNotice(
          data.justification && data.justification !== reason
            ? `The record did not support that reason, so it was judged a commercial ban. You gained ${data.infamy} infamy.`
            : `Order signed. You gained ${data.infamy} infamy.`
        );
      onUpdate?.();
      await refresh();
      setQuery("");
      setMatches([]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update the restriction.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-3 rounded-lg border border-card-border p-4">
      <h3 className="font-semibold">Foreign company restrictions</h3>
      <p className="text-body-sm text-muted">
        Act on a foreign company&apos;s licence to operate here. Every order keeps it and the
        companies it controls from opening or buying new sites. Restrictions last until lifted. No
        order blocks trade.
      </p>
      {error && (
        <p role="alert" className="text-body-sm text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-body-sm text-foreground">
          {notice}
        </p>
      )}
      {canAct && (
        <>
          <label className="block text-body-sm">
            Order
            <select
              className="mt-1 w-full rounded border border-card-border bg-background px-3 py-2"
              value={action}
              onChange={(event) => setAction(event.target.value as LicenceAction)}
            >
              <option value="restrict">Restrict new sites</option>
              <option value="suspend">Suspend licence</option>
              <option value="revoke">Revoke licence</option>
            </select>
            <span className="mt-1 block text-muted">{ACTIONS[action].effect}</span>
          </label>
          {action !== "restrict" && (
            <label className="block text-body-sm">
              Stated reason
              <select
                className="mt-1 w-full rounded border border-card-border bg-background px-3 py-2"
                value={reason}
                onChange={(event) => setReason(event.target.value as BanJustification)}
              >
                {Object.entries(REASONS).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value.label}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-muted">
                {REASONS[reason].needs} A supported reason costs you little infamy. An unsupported
                one is judged as commercial, which costs 5 to 8, more for a well-run company.
              </span>
            </label>
          )}
          <label className="block text-body-sm">
            Industry
            <select
              className="mt-1 w-full rounded border border-card-border bg-background px-3 py-2"
              value={sector}
              onChange={(event) => setSector(event.target.value as OperatingSectorType | "all")}
            >
              <option value="all">Every industry</option>
              {OPERATING_SECTOR_CHOICES.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-body-sm">
            Find a foreign company
            <input
              className="mt-1 w-full rounded border border-card-border bg-background px-3 py-2"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Name or ticker"
            />
          </label>
          {(query.trim().length >= 2 ? matches : [])
            .filter(
              (company) =>
                company.countryId &&
                company.countryId !== countryId &&
                (action !== "restrict" ||
                  !rows.some(
                    (row) => row.corporationId === company.id && row.sectorType === sector
                  ))
            )
            .map((company) => (
              <div
                key={company.id}
                className="flex items-center justify-between gap-3 text-body-sm"
              >
                <span>
                  {company.name}
                  {company.ticker ? ` (${company.ticker})` : ""}
                </span>
                <button
                  type="button"
                  className="underline"
                  disabled={busy}
                  onClick={() => void change(company.id, sector, true)}
                >
                  {ACTIONS[action].button}
                </button>
              </div>
            ))}
          <p className="text-body-sm text-muted">
            Signing an order costs one cabinet action. Lifting one is free.
          </p>
        </>
      )}
      {rows.length === 0 ? (
        <p className="text-body-sm text-muted">No company restrictions.</p>
      ) : (
        rows.map((row) => (
          <div
            key={`${row.corporationId}:${row.sectorType}`}
            className="flex items-center justify-between gap-3 text-body-sm"
          >
            <span>
              {row.name}
              {row.ticker ? ` (${row.ticker})` : ""} -{" "}
              {OPERATING_SECTOR_CHOICES.find((option) => option.key === row.sectorType)?.label ??
                row.sectorType}
              {row.action && row.action !== "restrict"
                ? `, ${ACTIONS[row.action].standing}${row.expiresTurn ? ` until turn ${row.expiresTurn}` : ""}`
                : ""}
            </span>
            {canAct && (
              <button
                type="button"
                className="underline"
                disabled={busy}
                onClick={() => void change(row.corporationId, row.sectorType, false)}
              >
                Lift
              </button>
            )}
          </div>
        ))
      )}
    </section>
  );
}
