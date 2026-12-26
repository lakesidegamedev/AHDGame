"use client";

import Link from "next/link";
import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import { CountryFlag } from "@/components/CountryFlag";
import { Slider } from "@/components/ui/Slider";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import { countryUrl } from "@/lib/urls";
import {
  IMF_BOARD_RATE_DELTA_BOUND,
  IMF_BOARD_OVERRIDE_WINDOW_TURNS,
  IMF_BOARD_CAPTURE_DELTA_BOUND,
} from "@/lib/sovereignDefault/constants";

interface Override {
  countryCode: string;
  windowEndAtRealtimeMs: number;
  windowEndAtTurn?: number | null;
  crisisChoice: string | null;
  facilityTerms: { principal: number; annualRate: number; incomeCaptureFraction: number };
}

interface Props {
  overrides: Override[];
  currentTurn: number | null;
  isBoardMember: boolean;
  isManagingDirector?: boolean;
  onActioned: () => void;
}

export function PendingBoardOverridesPanel({
  overrides,
  currentTurn,
  isBoardMember,
  isManagingDirector,
  onActioned,
}: Props) {
  return (
    <div
      id="imf-board-decisions"
      className="rounded-xl border border-card-border bg-card p-4 shadow-card"
    >
      <h2 className="text-body font-semibold text-foreground">
        {isBoardMember ? "Your board decisions" : "IMF board decisions"}
      </h2>
      {isManagingDirector && (
        <p className="mt-1 text-body-sm font-medium text-primary">
          Your role is managing director.
        </p>
      )}
      <p className="mt-2 text-body text-muted">
        A country starts the bailout through its debt crisis process. After a bailout is granted,
        the board has {IMF_BOARD_OVERRIDE_WINDOW_TURNS} turns to adjust terms or issue a statement.
        The board can take one action per bailout. If it takes no action, the original terms stay in
        place.
      </p>
      {overrides.length === 0 ? (
        <p className="mt-2 text-body text-muted">No bailouts are waiting for a board decision.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {overrides.map((o) => (
            <OverrideRow
              key={o.countryCode}
              row={o}
              currentTurn={currentTurn}
              isBoardMember={isBoardMember}
              onActioned={onActioned}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

// Sourced from server-side constants so the UI clamp visualization stays
// in sync if the bounds are recalibrated. The route still re-clamps on the
// server side regardless.
const RATE_DELTA_BOUND_PP = IMF_BOARD_RATE_DELTA_BOUND * 100;
const CAPTURE_DELTA_BOUND = IMF_BOARD_CAPTURE_DELTA_BOUND;

function OverrideRow({
  row,
  currentTurn,
  isBoardMember,
  onActioned,
}: {
  row: Override;
  currentTurn: number | null;
  isBoardMember: boolean;
  onActioned: () => void;
}) {
  const countryName = useCountryDisplayName();
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showModifyForm, setShowModifyForm] = useState(false);
  const [rateDelta, setRateDelta] = useState(0);
  const [captureDelta, setCaptureDelta] = useState(0);

  // Turn-first countdown (freezes on pause; matches the turn-based override
  // window) with a wall-clock fallback for windows opened before `.turn` existed.
  const remainingTurns =
    typeof row.windowEndAtTurn === "number" && currentTurn != null
      ? Math.max(0, row.windowEndAtTurn - currentTurn)
      : Math.max(0, Math.round((row.windowEndAtRealtimeMs - Date.now()) / 3_600_000));

  async function submit(action: string, extras: Record<string, unknown> = {}) {
    setSubmitting(action);
    setError(null);
    try {
      const res = await fetch("/api/imf/board/override", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          countryCode: row.countryCode,
          action,
          ...extras,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(apiErrorText(body, `Submission failed (${res.status})`));
        return;
      }
      onActioned();
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <li className="rounded-lg border border-card-border bg-card-elevated/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href={countryUrl(row.countryCode)}
          className="inline-flex items-center gap-2 font-medium text-foreground transition-colors hover:text-primary"
        >
          <CountryFlag country={row.countryCode} size="sm" />
          <span>{countryName(row.countryCode as CountryId)}</span>
        </Link>
        <span className="font-mono text-body-sm tabular-nums text-muted">
          {remainingTurns} turn{remainingTurns === 1 ? "" : "s"} remaining
        </span>
      </div>
      <p className="mt-1 text-body-sm text-muted">
        Choice: {row.crisisChoice ?? "n/a"} · Principal{" "}
        <span className="font-mono tabular-nums text-foreground">
          ${(row.facilityTerms.principal / 1e9).toFixed(1)}B
        </span>{" "}
        · rate{" "}
        <span className="font-mono tabular-nums text-foreground">
          {row.facilityTerms.annualRate.toFixed(1)}%
        </span>{" "}
        · Capture{" "}
        <span className="font-mono tabular-nums text-foreground">
          {(row.facilityTerms.incomeCaptureFraction * 100).toFixed(0)}%
        </span>
      </p>
      {isBoardMember ? (
        <>
          <div className="mt-2 grid gap-2 sm:grid-cols-4">
            <button
              type="button"
              onClick={() =>
                void submit("endorse", { statement: "Bailout terms endorsed by IMF Board." })
              }
              disabled={submitting !== null}
              className="rounded-md border border-success/40 bg-success/15 px-2 py-1.5 text-body-sm font-medium text-success transition-colors hover:bg-success/25 disabled:opacity-50"
            >
              {submitting === "endorse" ? "Submitting…" : "Endorse"}
            </button>
            <button
              type="button"
              onClick={() =>
                void submit("criticize", { statement: "Bailout terms criticized by IMF Board." })
              }
              disabled={submitting !== null}
              className="rounded-md border border-error/40 bg-error/15 px-2 py-1.5 text-body-sm font-medium text-error transition-colors hover:bg-error/25 disabled:opacity-50"
            >
              {submitting === "criticize" ? "Submitting…" : "Criticize"}
            </button>
            <button
              type="button"
              onClick={() => setShowModifyForm((v) => !v)}
              disabled={submitting !== null}
              className="rounded-md border border-warning/40 bg-warning/15 px-2 py-1.5 text-body-sm font-medium text-warning transition-colors hover:bg-warning/25 disabled:opacity-50"
            >
              {showModifyForm ? "Cancel modify" : "Modify terms"}
            </button>
            <button
              type="button"
              onClick={() => void submit("no-action")}
              disabled={submitting !== null}
              className="rounded-md border border-card-border bg-card px-2 py-1.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated disabled:opacity-50"
            >
              {submitting === "no-action" ? "Submitting…" : "No action"}
            </button>
          </div>
          {showModifyForm ? (
            <div className="mt-3 space-y-2 rounded-lg border border-warning/30 bg-warning/10 p-3">
              <div>
                <label className="block font-mono text-body-sm tabular-nums text-foreground">
                  Rate Δ (pp): {rateDelta.toFixed(2)} (clamped ±{RATE_DELTA_BOUND_PP}pp)
                </label>
                <Slider
                  variant="warning"
                  min={-RATE_DELTA_BOUND_PP}
                  max={RATE_DELTA_BOUND_PP}
                  step={0.1}
                  value={rateDelta}
                  onChange={(e) => setRateDelta(parseFloat(e.target.value))}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block font-mono text-body-sm tabular-nums text-foreground">
                  Capture Δ: {(captureDelta * 100).toFixed(1)}pp (clamped ±
                  {(CAPTURE_DELTA_BOUND * 100).toFixed(0)}pp)
                </label>
                <Slider
                  variant="warning"
                  min={-CAPTURE_DELTA_BOUND}
                  max={CAPTURE_DELTA_BOUND}
                  step={0.005}
                  value={captureDelta}
                  onChange={(e) => setCaptureDelta(parseFloat(e.target.value))}
                  className="w-full"
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  void submit("modify-terms", {
                    rateDelta,
                    captureDelta,
                  })
                }
                disabled={submitting !== null}
                className="rounded-md bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {submitting === "modify-terms" ? "Applying…" : "Apply modification"}
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <p className="mt-2 text-body-sm text-muted">Board members only.</p>
      )}
      {error ? <p className="mt-2 text-body-sm text-error">{error}</p> : null}
    </li>
  );
}
