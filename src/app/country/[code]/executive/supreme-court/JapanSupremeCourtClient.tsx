"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { apiErrorText } from "@/lib/errors/catalog";
import type { JapanCourtView } from "@/lib/countries/jp/supremeCourt/view";

const judgments = {
  upheld: "Upheld",
  vacated: "Vacated",
  "no-quorum": "No quorum",
  moot: "Measure no longer in force",
} as const;

const fieldClass = "w-full rounded-md border border-card-border bg-background px-2 py-2";

export default function JapanSupremeCourtClient({ countryId }: { countryId: string }) {
  const url = `/api/country/${countryId}/scotus/cases`;
  const [court, setCourt] = useState<JapanCourtView>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState("");
  const [grounds, setGrounds] = useState("");
  const [appointee, setAppointee] = useState("");
  const [seat, setSeat] = useState("");

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const response = await fetch(url, { signal, cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(apiErrorText(body, "Could not load the court."));
      setCourt(body);
    },
    [url]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch((problem) => {
      if (!controller.signal.aborted)
        setError(problem instanceof Error ? problem.message : "Could not load the court.");
    });
    return () => controller.abort();
  }, [load]);

  async function send(command: Record<string, unknown>, after?: () => void) {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      if (!response.ok)
        throw new Error(
          apiErrorText(await response.json().catch(() => ({})), "Could not update the docket.")
        );
      after?.();
      await load();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not update the docket.");
    } finally {
      setBusy(false);
    }
  }

  const selected = court?.targets.find((item) => `${item.kind}:${item.id}` === target);

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
      <header className="space-y-2">
        <h1 className="text-display font-bold">Supreme Court of Japan</h1>
        <p className="text-body text-muted">
          Constitutional cases on national laws and administrative review of government orders.
        </p>
      </header>
      {error && (
        <p className="text-error" role="alert">
          {error}
        </p>
      )}
      {!court && !error && <p role="status">Loading the docket…</p>}
      {court && (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="space-y-6">
            <section className="space-y-3" aria-labelledby="court-docket">
              <h2 id="court-docket" className="text-heading font-semibold">
                Docket
              </h2>
              {court.cases.length === 0 && <p className="text-muted">No cases have been filed.</p>}
              {court.cases.map((entry) => (
                <article
                  key={entry.id}
                  className="space-y-2 rounded-lg border border-card-border bg-card p-4"
                >
                  <p className="text-body-sm text-muted">
                    {entry.targetKind === "law" ? "Constitutional review" : "Administrative review"}
                  </p>
                  <h3 className="font-semibold">{entry.title}</h3>
                  <p className="break-words text-body-sm">{entry.grounds}</p>
                  <p className="text-body-sm text-muted">Filed by {entry.petitionerName}</p>
                  {entry.result ? (
                    <div className="space-y-1">
                      <p className="font-semibold">{judgments[entry.result.judgment]}</p>
                      {"uphold" in entry.result && (
                        <p className="text-body-sm text-muted">
                          {entry.result.uphold} uphold, {entry.result.vacate} vacate,{" "}
                          {entry.result.absent} absent or recused
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-body-sm text-muted">
                      Voting closes on turn {entry.closesTurn}.
                    </p>
                  )}
                  {entry.canVote && (
                    <div className="flex gap-2">
                      {(["uphold", "vacate"] as const).map((vote) => (
                        <Button
                          key={vote}
                          type="button"
                          disabled={busy || entry.myVote === vote}
                          onClick={() => void send({ action: "vote", caseId: entry.id, vote })}
                        >
                          {vote === "uphold" ? "Uphold" : "Vacate"}
                          {entry.myVote === vote ? " · voted" : ""}
                        </Button>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </section>
            {court.canFile && (
              <section
                className="rounded-lg border border-card-border bg-card p-4"
                aria-labelledby="file-case"
              >
                <h2 id="file-case" className="mb-3 text-heading font-semibold">
                  File a case
                </h2>
                {court.targets.length ? (
                  <form
                    className="space-y-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (selected)
                        void send(
                          { action: "file", targetId: selected.id, kind: selected.kind, grounds },
                          () => {
                            setGrounds("");
                            setTarget("");
                          }
                        );
                    }}
                  >
                    <label className="grid gap-1 text-body-sm">
                      Challenged measure
                      <select
                        className={fieldClass}
                        value={target}
                        onChange={(event) => setTarget(event.target.value)}
                        required
                      >
                        <option value="">Select a law or order</option>
                        {court.targets.map((item) => (
                          <option key={`${item.kind}:${item.id}`} value={`${item.kind}:${item.id}`}>
                            {item.kind === "law" ? "Law" : "Order"} · {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-body-sm">
                      Grounds for review
                      <textarea
                        className={fieldClass}
                        value={grounds}
                        onChange={(event) => setGrounds(event.target.value)}
                        minLength={20}
                        maxLength={900}
                        required
                      />
                    </label>
                    <Button
                      type="submit"
                      disabled={busy || !selected || grounds.trim().length < 20}
                    >
                      File case
                    </Button>
                  </form>
                ) : (
                  <p className="text-muted">
                    There are no eligible measures to challenge right now.
                  </p>
                )}
              </section>
            )}
          </div>
          <section
            className="space-y-3 rounded-lg border border-card-border bg-card p-4"
            aria-labelledby="grand-bench"
          >
            <h2 id="grand-bench" className="text-heading font-semibold">
              Grand Bench
            </h2>
            <p className="text-body-sm text-muted">
              {court.quorum} justices are required for a judgment.
            </p>
            <ol className="divide-y divide-card-border text-body-sm">
              {court.seats.map((position) => (
                <li key={position.seat} className="flex justify-between gap-2 py-1.5">
                  <span>{position.seat === 1 ? "Chief Justice" : `Justice ${position.seat}`}</span>
                  <span className="text-right text-muted">
                    {position.name ?? "Simulated justice"}
                  </span>
                </li>
              ))}
            </ol>
            {court.canAppoint && (
              <form
                className="space-y-3 border-t border-card-border pt-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (seat && appointee)
                    void send(
                      { action: "appoint", seat: Number(seat), characterId: appointee },
                      () => {
                        setSeat("");
                        setAppointee("");
                      }
                    );
                }}
              >
                <label className="grid gap-1 text-body-sm">
                  Seat to fill
                  <select
                    className={fieldClass}
                    value={seat}
                    onChange={(event) => setSeat(event.target.value)}
                    required
                  >
                    <option value="">Select a seat</option>
                    {court.seats
                      .filter((row) => row.name === null)
                      .map((row) => (
                        <option key={row.seat} value={row.seat}>
                          {row.seat === 1 ? "Chief Justice" : `Justice ${row.seat}`}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="grid gap-1 text-body-sm">
                  Appointee
                  <select
                    className={fieldClass}
                    value={appointee}
                    onChange={(event) => setAppointee(event.target.value)}
                    required
                  >
                    <option value="">Select a character</option>
                    {court.appointees.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                  </select>
                </label>
                <Button type="submit" disabled={busy || !seat || !appointee}>
                  Appoint justice
                </Button>
              </form>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
