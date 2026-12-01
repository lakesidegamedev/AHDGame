"use client";

import { useCallback, useEffect, useState } from "react";

type Data = {
  currentTurn: number;
  canAct: boolean;
  senators: {
    seatId: string;
    targetId: string;
    targetKind: "character" | "npp";
    electedAt: string | null;
    name: string;
    state: string;
    senateClass: number;
    eligible: boolean;
  }[];
  motions: {
    caseId: string;
    seatId: string;
    targetName: string;
    status: "voting" | "passed" | "failed" | "stale";
    state: string;
    reason: string;
    filedByName: string;
    endsOnTurn: number;
    myVote: string | null;
    tally: { seats: number; ayes: number; nays: number; needed: number };
  }[];
};

export function SenateExpulsionPanel() {
  const [data, setData] = useState<Data | null>(null);
  const [selected, setSelected] = useState<Data["senators"][number] | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    const response = await fetch("/api/congress/senate-expulsions");
    if (!response.ok) throw new Error("Could not load Senate motions.");
    const next = (await response.json()) as Data;
    setData(next);
    setSelected((previous) => {
      if (!previous) return null;
      const current = next.senators.find((s) => s.seatId === previous.seatId);
      return current &&
        current.targetId === previous.targetId &&
        current.targetKind === previous.targetKind &&
        current.electedAt === previous.electedAt
        ? previous
        : null;
    });
  }, []);
  useEffect(() => {
    void refresh().catch((e) => setError(e.message));
  }, [refresh]);
  async function submit(body: object) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/congress/senate-expulsions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not save your action.");
      setReason("");
      setSelected(null);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save your action.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="rounded-xl border border-card-border bg-card p-5 space-y-3">
      <h2 className="font-bold text-heading">Senate expulsion motions</h2>
      <p className="text-body-sm text-muted">
        A motion runs for 24 turns and requires two thirds of seated Senate seats. NPP senators vote
        when the motion closes. A single motion cannot expel a multi-seat bloc.
      </p>
      {error && (
        <p role="alert" className="text-error">
          {error}
        </p>
      )}
      {!data ? (
        <p>Loading motions…</p>
      ) : (
        <>
          {data.motions.length === 0 && <p className="text-muted">No open motions.</p>}
          {data.motions.map((m) => (
            <div key={m.caseId} className="rounded border border-card-border p-3 space-y-2">
              <p className="font-semibold">
                {m.targetName} ({m.state}) · {m.status}
              </p>
              <p>{m.reason}</p>
              <p className="text-body-sm text-muted">
                Filed by {m.filedByName} · closes turn {m.endsOnTurn} · {m.tally.ayes} for,{" "}
                {m.tally.nays} against, {m.tally.needed} needed
              </p>
              {data.canAct && m.status === "voting" && (
                <div className="flex gap-2">
                  {(["aye", "nay", "abstain"] as const).map((vote) => (
                    <button
                      key={vote}
                      disabled={busy}
                      className="rounded border border-card-border px-3 py-1"
                      onClick={() => void submit({ action: "vote", caseId: m.caseId, vote })}
                    >
                      {vote === m.myVote ? `✓ ${vote}` : vote}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          {data.canAct && (
            <div className="space-y-2">
              <label className="block">
                Senator{" "}
                <select
                  className="block w-full rounded border border-card-border bg-background p-2"
                  value={selected?.seatId ?? ""}
                  onChange={(e) =>
                    setSelected(data.senators.find((s) => s.seatId === e.target.value) ?? null)
                  }
                >
                  <option value="">Choose a senator</option>
                  {data.senators.map((s) => (
                    <option key={s.seatId} disabled={!s.eligible} value={s.seatId}>
                      {s.name} ({s.state}, class {s.senateClass})
                      {s.eligible ? "" : " - unavailable (multi-seat or missing term)"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                Reason{" "}
                <textarea
                  className="block w-full rounded border border-card-border bg-background p-2"
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <button
                className="rounded border border-primary px-3 py-2"
                disabled={busy || !selected?.electedAt || reason.trim().length < 10}
                onClick={() =>
                  selected &&
                  void submit({
                    action: "file",
                    seatId: selected.seatId,
                    targetId: selected.targetId,
                    targetKind: selected.targetKind,
                    electedAt: selected.electedAt,
                    reason,
                  })
                }
              >
                File motion
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
