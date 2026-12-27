"use client";

import { useState } from "react";
import { apiErrorText } from "@/lib/errors/catalog";
import { regionApiUrl } from "@/lib/urls";

type Option = { id: string; name: string; kind: "character" | "npp" };

export function LieutenantGovernorPanel({
  countryId,
  stateId,
  initialName,
  canAppoint,
}: {
  countryId: string;
  stateId: string;
  initialName: string | null;
  canAppoint: boolean;
}) {
  const [name, setName] = useState(initialName);
  const [options, setOptions] = useState<Option[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const endpoint = `${regionApiUrl(countryId, stateId)}/officials?view=lieutenant-governor`;

  async function loadOptions() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint);
      const data = await response.json();
      if (!response.ok) throw new Error(apiErrorText(data, "Could not load eligible residents."));
      setName(data.name);
      setOptions(data.options);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load eligible residents.");
    } finally {
      setBusy(false);
    }
  }

  async function save(appointee: Option | null) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          appointee: appointee ? { id: appointee.id, kind: appointee.kind } : null,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(apiErrorText(data, "Could not update the appointment."));
      setName(data.name);
      setSelectedId("");
      setOptions(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the appointment.");
    } finally {
      setBusy(false);
    }
  }

  const selected = options?.find((option) => option.id === selectedId);
  return (
    <section className="space-y-2.5 rounded-xl border border-card-border bg-card p-5 shadow-card">
      <h2 className="text-body-sm font-semibold uppercase tracking-wider text-muted">
        Lieutenant Governor
      </h2>
      <p className="text-body font-semibold text-foreground" aria-live="polite">
        {name ?? "Vacant"}
      </p>
      {canAppoint &&
        (options === null ? (
          <button
            type="button"
            className="text-body-sm font-medium text-primary hover:underline"
            disabled={busy}
            onClick={() => void loadOptions()}
          >
            Manage appointment
          </button>
        ) : (
          <div className="space-y-2">
            <label className="block text-body-sm">
              Appointee
              <select
                value={selectedId}
                className="mt-1 w-full rounded border border-card-border bg-background px-2 py-1"
                onChange={(event) => setSelectedId(event.target.value)}
              >
                <option value="">Choose a resident</option>
                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                    {option.kind === "npp" ? " (NPP)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                className="text-primary"
                disabled={busy || !selected}
                onClick={() => {
                  if (selected) void save(selected);
                }}
              >
                Appoint
              </button>
              {name && (
                <button
                  type="button"
                  className="text-error"
                  disabled={busy}
                  onClick={() => void save(null)}
                >
                  Clear appointment
                </button>
              )}
              <button
                type="button"
                className="text-muted"
                disabled={busy}
                onClick={() => {
                  setSelectedId("");
                  setOptions(null);
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        ))}
      {error && (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      )}
    </section>
  );
}
