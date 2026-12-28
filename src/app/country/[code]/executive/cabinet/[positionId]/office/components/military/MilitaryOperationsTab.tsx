"use client";

import { useState } from "react";
import type { ManpowerView, MilitaryUnitView } from "../../useCabinetOffice";
import { ManpowerPanel } from "./ManpowerPanel";
import { POSTURES } from "@/lib/constants/military";
import { RESERVE_THEATER_ID } from "@/lib/military/theaters";
import { Badge } from "../dossier/Badge";
import {
  COMMANDER_TACTICS,
  COMMANDER_TACTIC_LABELS,
  type CommanderTactic,
} from "@/lib/military/rules/commanderTactics";

/** A unit's location label. Conflicts are dynamic now, so a non-reserve location is
 *  the conflict id itself (its display name is threaded in by the conflict board). */
function theaterLabel(id: string): string {
  return id === RESERVE_THEATER_ID ? "Homeland" : id;
}

export function MilitaryOperationsTab({
  units,
  manpower,
  countryCode,
  positionId,
  canWrite,
}: {
  units: MilitaryUnitView[];
  manpower?: ManpowerView;
  countryCode?: string;
  positionId?: string;
  canWrite?: boolean;
}) {
  const forward = units.filter((u) => u.posture === "forward" || u.posture === "alert");
  const [templateId, setTemplateId] = useState("peer_armored");
  const [playerTactic, setPlayerTactic] = useState<CommanderTactic>("standard");
  const [exerciseMsg, setExerciseMsg] = useState<string | null>(null);
  const [exerciseErr, setExerciseErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  async function runWargame(commit: boolean) {
    if (!countryCode || !positionId || running) return;
    setRunning(true);
    setExerciseErr(null);
    setExerciseMsg(null);
    try {
      const res = await fetch(
        `/api/country/${countryCode}/executive/cabinet/${positionId}/military/wargame`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ templateId, playerTactic, reconLevel: 1, commit }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setExerciseErr(typeof data?.error === "string" ? data.error : "Exercise failed.");
        return;
      }
      const ex = data.exercise;
      setExerciseMsg(
        `${ex.templateLabel}: ${ex.oddsPct}% odds (+/-${ex.uncertaintyBandPct}%), ${ex.result.verdict}. ${ex.tacticMatchup.note}` +
          (data.committed
            ? ` Committed: +${data.readinessPulse} readiness, +${data.generalXpPulse} general XP.`
            : " Dry run only (no live changes).")
      );
    } catch {
      setExerciseErr("Could not reach the wargame endpoint.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      {manpower && countryCode && positionId && (
        <ManpowerPanel
          manpower={manpower}
          countryCode={countryCode}
          positionId={positionId}
          canWrite={!!canWrite}
        />
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {POSTURES.map((p) => {
          const n = units.filter((u) => u.posture === p.id).length;
          return (
            <div key={p.id} className="rounded-xl border border-card-border bg-card p-3.5">
              <div className="dossier-label text-muted">{p.label}</div>
              <div className="tabular mt-1 text-heading font-bold text-foreground">{n}</div>
              <div className="text-body-sm text-muted">units</div>
            </div>
          );
        })}
      </div>

      {forward.length > 0 && (
        <div className="gov-panel rounded-xl p-4">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-warning" aria-hidden />
            <span className="text-body-sm font-semibold text-gov-soft">
              {forward.length} unit{forward.length === 1 ? "" : "s"} forward-deployed or on high
              alert
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {forward.map((u) => (
              <Badge key={u._id} tone="warning" className="!text-body-sm">
                {u.name.split(" ").slice(0, 2).join(" ")} · {theaterLabel(u.theaterId)}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {countryCode && positionId && (
        <div className="gov-panel space-y-3 rounded-xl p-4">
          <div className="dossier-label text-muted">Peacetime Wargames</div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Wargame scenario"
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              className="rounded border border-card-border bg-card px-2.5 py-1.5 text-body-sm text-foreground"
            >
              <option value="peer_armored">Peer Armored Corps</option>
              <option value="mountain_defense">Highland Defense</option>
              <option value="littoral_amphib">Coastal Amphibious</option>
              <option value="air_heavy_blitz">Air-Land Blitz</option>
              <option value="insurgency_hold">Protracted Insurgency</option>
            </select>
            <select
              aria-label="Wargame tactic"
              value={playerTactic}
              onChange={(e) => setPlayerTactic(e.target.value as CommanderTactic)}
              className="rounded border border-card-border bg-card px-2.5 py-1.5 text-body-sm text-foreground"
            >
              {COMMANDER_TACTICS.map((t) => (
                <option key={t} value={t}>
                  {COMMANDER_TACTIC_LABELS[t]}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={running}
              onClick={() => runWargame(false)}
              className="rounded border border-card-border bg-card px-3 py-1.5 text-body-sm font-medium text-foreground"
            >
              Run Dry Sim
            </button>
            {canWrite && (
              <button
                type="button"
                disabled={running}
                onClick={() => runWargame(true)}
                className="rounded border border-card-border bg-card px-3 py-1.5 text-body-sm font-semibold text-foreground"
              >
                Conduct Exercise
              </button>
            )}
          </div>
          {exerciseErr && <p className="text-body-sm text-error">{exerciseErr}</p>}
          {exerciseMsg && <p className="text-body-sm text-muted">{exerciseMsg}</p>}
        </div>
      )}

      <p className="text-body-sm text-muted">
        Theater deployment is directed from the Conflicts &rsaquo; Combat Command board. This tab
        reflects force posture and readiness; the roster manages recruitment, modernization, and
        upkeep.
      </p>
    </div>
  );
}
