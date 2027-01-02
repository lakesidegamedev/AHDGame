"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import { PlayerSelector } from "@/components/PlayerSelector";
import { useDialogA11y } from "@/components/ui/useDialogA11y";

interface AppointSubsidiaryCeoModalProps {
  corporationId: string;
  corporationName: string;
  onClose: () => void;
  onAppointed: () => void;
}

/**
 * Parent CEO appoints a subsidiary CEO: human (name search) or NPP
 * caretaker. Ineligible humans are rejected server-side by the
 * one-person rule; the error surfaces inline.
 */
export function AppointSubsidiaryCeoModal({
  corporationId,
  corporationName,
  onClose,
  onAppointed,
}: AppointSubsidiaryCeoModalProps) {
  const { dialogProps, titleId } = useDialogA11y(onClose);
  const [ceoType, setCeoType] = useState<"npp" | "character">("npp");
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function handleSubmit() {
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(`/api/corporations/${corporationId}/subsidiary/appoint-ceo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          ceoType === "character" ? { ceoType, characterId: selected?.id } : { ceoType }
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(apiErrorText(data, "Failed to appoint CEO"));
        return;
      }
      onAppointed();
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      {...dialogProps}
    >
      <div className="w-full max-w-md rounded-xl border border-card-border bg-card p-5 space-y-4">
        <h2 id={titleId} className="text-body-lg font-bold text-foreground">
          Appoint CEO: {corporationName}
        </h2>
        <p className="text-body-sm text-muted">
          A subsidiary must be operated by a different player than the parent, or by an NPP
          caretaker. In another country, a different character on the parent account may run it.
        </p>

        <div className="space-y-2">
          <label className="flex items-center gap-2 text-body">
            <input
              type="radio"
              name="ceoType"
              checked={ceoType === "npp"}
              onChange={() => setCeoType("npp")}
            />
            NPP caretaker (auto-selected)
          </label>
          <label className="flex items-center gap-2 text-body">
            <input
              type="radio"
              name="ceoType"
              checked={ceoType === "character"}
              onChange={() => setCeoType("character")}
            />
            Player character
          </label>
        </div>

        {ceoType === "character" && (
          <div className="space-y-2">
            <PlayerSelector
              placeholder="Search for a player by name…"
              onSelect={(c) => {
                setSelected({ id: c.id, name: c.name });
                setErr("");
              }}
            />
            {selected && (
              <p className="text-body-sm text-muted">
                Selected: <span className="font-semibold text-foreground">{selected.name}</span>
              </p>
            )}
          </div>
        )}

        {err && <p className="text-body-sm text-error">{err}</p>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-semibold"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={busy || (ceoType === "character" && !selected)}
            className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
          >
            {busy ? "Working…" : "Appoint CEO"}
          </button>
        </div>
      </div>
    </div>
  );
}
