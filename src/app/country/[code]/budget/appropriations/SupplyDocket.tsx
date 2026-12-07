"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useGameEvents } from "@/hooks/useGameEvents";
import { supplyDocketUrl, type SupplyDocketView } from "@/lib/appropriations/docketView";
import { BILL_PROPOSE_ACTION_COST } from "@shared/constants/legislation";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  legislatureApiUrl,
  legislatureUrl,
  regionApiSubUrl,
  regionLegislatureUrl,
  regionStateBillUrl,
} from "@/lib/urls";

const statusLabels = {
  opening: "Opening funding",
  funded: "Annual funding in force",
  continuation: "Temporary funding in force",
  shutdown: "Government shutdown",
};
const control = "rounded border border-card-border bg-background px-3 py-2 text-foreground";

export function SupplyDocket({ countryId, stateId }: { countryId: string; stateId?: string }) {
  const [view, setView] = useState<SupplyDocketView | null>(null);
  const [error, setError] = useState("");
  const [needsLogin, setNeedsLogin] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((value) => value + 1);
  useGameEvents(reload, ["turn_complete", "bill_enacted"]);

  useEffect(() => {
    let active = true;
    const endpoint =
      `/api/country/${countryId.toLowerCase()}/appropriations` +
      (stateId ? `?state=${encodeURIComponent(stateId)}` : "");
    async function load() {
      try {
        const response = await fetch(endpoint, { cache: "no-store" });
        const body = await response.json();
        if (active) setNeedsLogin(response.status === 401);
        if (!response.ok) throw new Error(apiErrorText(body, "Could not load the funding docket."));
        if (active) {
          setView(body);
          setError("");
        }
      } catch (cause) {
        if (active) {
          setView(null);
          setError(cause instanceof Error ? cause.message : "Could not load the funding docket.");
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [countryId, stateId, revision]);

  const legislature = stateId
    ? regionLegislatureUrl(countryId, stateId)
    : legislatureUrl(countryId);
  return (
    <main className="mx-auto max-w-4xl space-y-4 p-4 md:p-6">
      <Link className="text-body-sm text-primary-ink underline" href={legislature}>
        Back to legislature
      </Link>
      <h1 className="text-2xl font-semibold text-foreground">
        {view ? `${view.scopeName} funding docket` : "Legislative funding docket"}
      </h1>
      {error && (
        <div role="alert">
          {error}{" "}
          {needsLogin ? (
            <Link
              className="text-primary-ink underline"
              href={`/login?returnTo=${encodeURIComponent(supplyDocketUrl(countryId, stateId))}`}
            >
              Sign in
            </Link>
          ) : (
            <button className="text-primary-ink underline" onClick={reload}>
              Retry
            </button>
          )}
        </div>
      )}
      {!view && !error && <p role="status">Loading funding docket...</p>}
      {view && (
        <SupplyForm
          key={JSON.stringify([view.docket.periodStart, view.docket.programs, view.sponsors])}
          view={view}
          countryId={countryId}
          stateId={stateId}
        />
      )}
    </main>
  );
}

export function SupplyForm({
  view,
  countryId,
  stateId,
}: {
  view: SupplyDocketView;
  countryId: string;
  stateId?: string;
}) {
  const { docket, sponsors } = view;
  const [periodStart, setPeriodStart] = useState(
    docket.status === "shutdown" ? docket.periodStart : docket.nextPeriodStart
  );
  const [kind, setKind] = useState<"annual" | "continuation">("annual");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const baseline =
    periodStart === docket.periodStart ? "currentPeriodPercent" : "nextPeriodPercent";
  const [sponsorIndex, setSponsorIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [risk, setRisk] = useState(false);
  const [billId, setBillId] = useState("");
  const sponsor = sponsors[sponsorIndex];
  const editable = kind === "annual" && Boolean(sponsor) && !billId;
  const billName = kind === "annual" ? "Annual appropriations" : "Continuing resolution";
  const lines =
    kind === "annual"
      ? docket.programs.flatMap((p) => {
          const input = edits[p.programId];
          return !p.protected && input !== undefined && Number(input) !== p[baseline]
            ? [{ programId: p.programId, percent: Number(input) }]
            : [];
        })
      : [];
  const jurisdiction = stateId
    ? regionApiSubUrl(countryId, stateId, "legislature/bills")
    : `${legislatureApiUrl(countryId)}/bills`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!sponsor || submitting.current || billId) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(jurisdiction, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `${billName} for turn ${periodStart}`,
          summary:
            kind === "continuation"
              ? "Continue existing funding rates for up to four turns."
              : "Authorize annual program funding at the rates set out in this bill.",
          category: "appropriations",
          provisions: [],
          supplyPlan: { periodStart, kind, lines },
          ...(stateId ? {} : { chamber: sponsor.chamber }),
          ...(sponsor.viaParty
            ? {
                proposeViaPartyNpp: true,
                ...(stateId
                  ? { expectStatePartyStrength: sponsor.usesStateStrength === true }
                  : {}),
              }
            : {}),
          ...(risk ? { confirmElectionRisk: true } : {}),
        }),
      });
      const body = await response.json();
      if (!response.ok) {
        setRisk(body.requiresElectionRiskConfirmation === true);
        throw new Error(apiErrorText(body, "Could not file the bill."));
      }
      if (typeof body.billId !== "string" || !body.billId)
        throw new Error("Check the legislature to confirm whether the bill was filed.");
      setBillId(body.billId);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Check the legislature before trying again."
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-5"
      onSubmit={submit}
      onChange={() => {
        setError("");
        setRisk(false);
      }}
    >
      <section
        className="rounded-xl border border-card-border bg-card p-4"
        aria-label="Current funding"
      >
        <h2 className="text-lg font-semibold">{statusLabels[docket.status]}</h2>
        <p className="text-body-sm">
          Turn {view.turn}. This fiscal period starts on turn {docket.periodStart}. The next period
          starts on turn {docket.nextPeriodStart}.
          {docket.fundedThrough !== null && ` Funding runs through turn ${docket.fundedThrough}.`}
        </p>
        {docket.status === "shutdown" && (
          <p className="mt-2 text-warning">
            Protected obligations continue. Discretionary programs require enacted funding to
            resume.
          </p>
        )}
      </section>
      {sponsor && !billId && (
        <fieldset disabled={busy} className="space-y-3">
          <legend className="text-lg font-semibold">Propose funding</legend>
          <div className="flex flex-wrap gap-4">
            <label className="flex flex-col gap-1">
              Fiscal period
              <select
                value={periodStart}
                onChange={(e) => {
                  setEdits({});
                  setPeriodStart(Number(e.target.value));
                }}
                className={control}
              >
                <option value={docket.periodStart}>Current, turn {docket.periodStart}</option>
                <option value={docket.nextPeriodStart}>Next, turn {docket.nextPeriodStart}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              Measure
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value === "annual" ? "annual" : "continuation")}
                className={control}
              >
                <option value="annual">Annual appropriations</option>
                <option value="continuation">Continuing resolution</option>
              </select>
            </label>
            {sponsors.length > 1 && (
              <label className="flex flex-col gap-1">
                Sponsor
                <select
                  value={sponsorIndex}
                  onChange={(e) => setSponsorIndex(Number(e.target.value))}
                  className={control}
                >
                  {sponsors.map((s, i) => (
                    <option key={s.chamber + String(s.viaParty)} value={i}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {kind === "annual" ? (
            <p className="text-body-sm">
              Set each program as a percentage of its enacted level. Leave the rates as they are to
              renew funding.
            </p>
          ) : (
            <p className="text-body-sm">
              Keep existing rates for up to four turns, ending no later than the close of the fiscal
              period.
            </p>
          )}
        </fieldset>
      )}
      <section className="rounded-xl border border-card-border bg-card p-4">
        <h2 className="mb-2 text-lg font-semibold">Programs</h2>
        {docket.programs.length === 0 ? (
          <p>No programs are on this docket.</p>
        ) : (
          <table className="w-full text-left text-body-sm">
            <thead>
              <tr>
                <th scope="col">Program</th>
                <th scope="col">Active funding</th>
                {editable && <th scope="col">Proposed rate</th>}
              </tr>
            </thead>
            <tbody>
              {docket.programs.map((p) => (
                <tr key={p.programId} className="border-t border-card-border">
                  <th className="py-2 pr-2 font-medium" scope="row">
                    {p.title}
                    {p.protected && (
                      <span className="block text-xs text-muted">Protected by law</span>
                    )}
                  </th>
                  <td>{p.percent}%</td>
                  {editable && (
                    <td>
                      {p.protected ? (
                        "100% (protected)"
                      ) : (
                        <label>
                          <input
                            className={`${control} w-20`}
                            aria-label={`Proposed rate for ${p.title}`}
                            type="number"
                            min={0}
                            max={200}
                            step={1}
                            required
                            disabled={busy}
                            value={edits[p.programId] ?? p[baseline]}
                            onChange={(e) =>
                              setEdits((previous) => ({
                                ...previous,
                                [p.programId]: e.target.value,
                              }))
                            }
                          />{" "}
                          %
                        </label>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {error && (
        <p role="alert" className="text-error">
          {error}
        </p>
      )}
      {billId ? (
        <p role="status">
          Bill filed.{" "}
          <Link
            className="text-primary-ink underline"
            href={
              stateId ? regionStateBillUrl(countryId, stateId, billId) : `/congress/bills/${billId}`
            }
          >
            View the bill and vote
          </Link>
        </p>
      ) : sponsor ? (
        <div className="space-y-2">
          <p className="text-body-sm text-muted">
            {sponsor.usesStateStrength
              ? "Filing spends regional party strength."
              : `Filing costs ${BILL_PROPOSE_ACTION_COST} action points.`}
          </p>
          <button
            type="submit"
            disabled={busy}
            className="rounded bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-50"
          >
            {busy
              ? "Filing..."
              : risk
                ? "Confirm election risk and file bill"
                : "File funding bill"}
          </button>
        </div>
      ) : (
        <p className="text-body-sm text-muted">
          A seated legislator or a party chair with an available legislative sponsor can file a
          funding bill here.
        </p>
      )}
    </form>
  );
}
