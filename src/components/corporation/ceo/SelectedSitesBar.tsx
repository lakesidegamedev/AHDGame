"use client";

import { useState } from "react";
import { InlineStatus, SmallButton } from "../dense/DenseKit";

export type SiteCapacityAction = "mothball" | "reactivate";

export interface SiteCapacityResult {
  ok: boolean;
  capacity?: {
    action: SiteCapacityAction;
    eligibleCount: number;
    lockedCount: number;
    changedCount: number;
  };
  error?: string;
}

/** Pauses or restarts the given sites; a preview counts them without writing. */
export type SiteCapacityFn = (
  sectorIds: string[],
  action: SiteCapacityAction,
  preview: boolean
) => Promise<SiteCapacityResult>;

const sites = (n: number) => `${n} ${n === 1 ? "site" : "sites"}`;

/** What can be done to the checked sites together. Prices, output and pay are set on the controls above. */
export function SelectedSitesBar({
  selectedIds,
  onClear,
  actions,
  onCapacity,
}: {
  selectedIds: string[];
  onClear: () => void;
  actions?: React.ReactNode;
  /** Absent where plants cannot be paused. */
  onCapacity?: SiteCapacityFn;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [preview, setPreview] = useState<{
    action: SiteCapacityAction;
    ids: string[];
    eligible: number;
    locked: number;
  } | null>(null);

  async function previewCapacity(action: SiteCapacityAction) {
    if (!onCapacity) return;
    setBusy(true);
    setMessage(null);
    const result = await onCapacity(selectedIds, action, true);
    setBusy(false);
    if (!result.ok || !result.capacity) {
      setMessage({ tone: "error", text: result.error ?? "Failed to preview" });
      return;
    }
    if (result.capacity.eligibleCount === 0) {
      setMessage({
        tone: "error",
        text:
          action === "mothball"
            ? "None of these sites is running and free to pause."
            : "None of these sites is paused.",
      });
      return;
    }
    setPreview({
      action,
      ids: selectedIds,
      eligible: result.capacity.eligibleCount,
      locked: result.capacity.lockedCount,
    });
  }

  async function confirm() {
    if (!onCapacity || !preview) return;
    const { action, ids } = preview;
    setPreview(null);
    setBusy(true);
    const result = await onCapacity(ids, action, false);
    setBusy(false);
    setMessage(
      result.ok
        ? {
            tone: "success",
            text: `${action === "mothball" ? "Mothballed" : "Reactivated"} ${sites(result.capacity?.changedCount ?? 0)}`,
          }
        : { tone: "error", text: result.error ?? "Failed" }
    );
  }

  return (
    <div className="space-y-1.5 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border/80 bg-card-elevated/30 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2 text-body-sm">
        <span className="font-medium text-foreground">{sites(selectedIds.length)} selected</span>
        {onCapacity && (
          <>
            <SmallButton
              disabled={busy || preview !== null}
              onClick={() => void previewCapacity("mothball")}
            >
              Mothball
            </SmallButton>
            <SmallButton
              disabled={busy || preview !== null}
              onClick={() => void previewCapacity("reactivate")}
            >
              Reactivate
            </SmallButton>
          </>
        )}
        {actions}
        <SmallButton onClick={onClear}>Clear</SmallButton>
      </div>
      {preview && (
        <div className="flex flex-wrap items-center gap-2 text-body-sm" role="status">
          <span className="text-foreground">
            {preview.action === "mothball" ? "Mothball" : "Reactivate"} {sites(preview.eligible)}.
            Production and upkeep adjust next turn.
            {preview.locked > 0 &&
              ` ${sites(preview.locked)} for sale or still being financed ${preview.locked === 1 ? "stays as it is" : "stay as they are"}.`}
          </span>
          <SmallButton tone="primary" disabled={busy} onClick={() => void confirm()}>
            Confirm
          </SmallButton>
          <SmallButton disabled={busy} onClick={() => setPreview(null)}>
            Cancel
          </SmallButton>
        </div>
      )}
      <InlineStatus message={message?.text} tone={message?.tone ?? "muted"} />
    </div>
  );
}
