"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { GROUND_GAME_PRESETS } from "@/lib/constants/groundGamePresets";
import {
  GERMAN_QUESTION_TARGET,
  GERMAN_QUESTION_CHALLENGER,
} from "@/lib/constants/settlementCrisis";
import { formatCount, formatPercent } from "@/lib/ui/numbers";

type View = {
  countryId: string;
  proposal: null | {
    id: string;
    status: string;
    approvals: { DE: boolean; DD: boolean };
    window: null | { opensTurn: number; closesTurn: number; westYes: number; eastYes: number };
    result: null | {
      west: { passed: boolean; finalYesShare: number };
      east: { passed: boolean; finalYesShare: number };
      passed: boolean;
    };
  };
};

export function PeacefulReunification({ countryId }: { countryId: string }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [presetId, setPresetId] = useState(GROUND_GAME_PRESETS[0].id);
  const request = useRef<{ key: string; id: string } | null>(null);
  const refresh = useCallback(async () => {
    const response = await fetch("/api/world/german-question?view=peaceful-reunification", {
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Could not load the referendum.");
    setView(await response.json());
  }, []);
  useEffect(() => {
    if (countryId !== GERMAN_QUESTION_TARGET && countryId !== GERMAN_QUESTION_CHALLENGER) return;
    void fetch("/api/world/german-question?view=peaceful-reunification", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Could not load the referendum.");
        return response.json();
      })
      .then(setView)
      .catch(() => setError("Could not load the referendum."));
  }, [countryId]);
  if (countryId !== GERMAN_QUESTION_TARGET && countryId !== GERMAN_QUESTION_CHALLENGER) return null;
  const proposal = view?.proposal;
  const consent = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/world/german-question?view=peaceful-reunification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "consent",
          countryId,
          ...(proposal?.status === "consenting" ? { proposalId: proposal.id } : {}),
        }),
      });
      if (!response.ok)
        throw new Error((await response.json()).error ?? "Could not record approval.");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record approval.");
    } finally {
      setBusy(false);
    }
  };
  const campaign = async (side: "yes" | "no") => {
    if (!proposal) return;
    const key = `${proposal.id}:${presetId}:${side}`;
    if (!request.current || request.current.key !== key)
      request.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/world/german-question?view=peaceful-reunification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "campaign",
          countryId,
          proposalId: proposal.id,
          presetId,
          side,
          requestId: request.current.id,
        }),
      });
      if (!response.ok) throw new Error((await response.json()).error ?? "Campaign action failed.");
      request.current = null;
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Campaign action failed.");
    } finally {
      setBusy(false);
    }
  };
  const preset = GROUND_GAME_PRESETS.find((item) => item.id === presetId);
  return (
    <section
      className="mx-auto my-6 max-w-4xl rounded border border-card-border p-4"
      aria-label="Peaceful German reunification"
    >
      <h2 className="text-heading font-semibold">Peaceful German reunification</h2>
      <p>
        Both governments must approve a shared referendum. Both electorates must vote yes to reunify
        under West Germany&apos;s government and currency.
      </p>
      {proposal?.status === "consenting" && (
        <p>
          Government approvals: West {proposal.approvals.DE ? "recorded" : "waiting"}; East{" "}
          {proposal.approvals.DD ? "recorded" : "waiting"}. Approvals are rechecked when voting
          opens.
        </p>
      )}
      {(!proposal || proposal.status === "consenting" || proposal.status === "rejected") && (
        <button
          type="button"
          disabled={busy || !view}
          onClick={() => void consent()}
          className="rounded border px-3 py-1"
        >
          {proposal?.status === "consenting" ? "Approve referendum" : "Propose referendum"}
        </button>
      )}
      {proposal?.status === "campaigning" && proposal.window && (
        <div>
          <p>
            Campaign closes on turn {proposal.window.closesTurn}. Current support: West{" "}
            {formatPercent(proposal.window.westYes)}; East {formatPercent(proposal.window.eastYes)}.
          </p>
          <label>
            Campaign action{" "}
            <select value={presetId} onChange={(event) => setPresetId(event.target.value)}>
              {GROUND_GAME_PRESETS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <p>
            {preset?.actions} actions and {formatCount(preset?.funds ?? 0)} campaign funds.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void campaign("yes")}
            className="mr-2 rounded border px-3 py-1"
          >
            Campaign yes
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void campaign("no")}
            className="rounded border px-3 py-1"
          >
            Campaign no
          </button>
        </div>
      )}
      {proposal?.status === "approved_pending_reunification" && (
        <p>Both electorates approved. Reunification is underway.</p>
      )}
      {proposal?.status === "reunified" && <p>Both electorates approved. Germany is reunited.</p>}
      {proposal?.status === "expired" && <p>The reunification proposal expired.</p>}
      {proposal?.status === "rejected" && (
        <p>The referendum was rejected by at least one electorate.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
