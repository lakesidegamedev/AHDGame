"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { missionNeedsTarget } from "@/lib/navair/missions";
import type { SupplyAdvice as Advice } from "@/lib/navair/rules/supply";
import { formatCount, formatPercent } from "@/lib/ui/numbers";
import { toneText } from "@/lib/ui/tone";
import { Card } from "@/components/ui/Card";
import { SupplyAdvice } from "./SupplyAdvice";

const FIELD_SELECT_CLASS =
  "ml-2 rounded-lg border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground transition-colors focus:border-primary/60 focus:outline-none disabled:opacity-50";

/** A problem with a formation that the commander can actually do something about. */
export interface FormationWarning {
  /** Short label shown against the formation. */
  text: string;
  severity: "bad" | "warn";
}

/**
 * What this formation is recovering, and if it is not, why not.
 *
 * A percentage says what is wrong. This says what to do about it, which is the difference
 * between a page that reports and a page that helps.
 */
export interface RepairNote {
  mending: boolean;
  text: string;
}

export interface CommandFormation {
  id: string;
  name: string;
  type: string;
  domain: "naval" | "air";
  station: string | null;
  stationName: string;
  mission: string | null;
  missionTarget: string | null;
  integrity: number;
  readiness: number;
  supply: number;
  /** True when the engine chose this posting, not the commander. */
  auto: boolean;
  warnings: FormationWarning[];
  /** Hull or airframe repair status, in words the commander can act on. */
  repair: RepairNote;
}

export interface MissionOption {
  key: string;
  label: string;
  desc: string;
}

/** The one-line answer to "how is my navy doing", shown before any of the detail. */
export interface ForceSummary {
  /** Regions where this country holds meaningful sea control, best first. */
  holding: { region: string; pct: number }[];
  /** Fronts this country is fighting on that are getting no close air support. */
  frontsWithoutAir: string[];
  /** Formations at or near the supply floor. */
  starving: number;
  atWar: boolean;
  /** Naval materiel in the national arsenal, for paid repair. */
  navalLots: number;
  /** Air materiel in the national arsenal, for paid repair. */
  airLots: number;
}

export interface StationOption {
  id: string;
  name: string;
  /** False for regions this formation cannot operate from, e.g. dry land for a fleet. */
  allowed: boolean;
  port?: number;
  /**
   * Why a fleet cannot be stationed here. "land" is a region typed as dry land, which can
   * still have a port rating; "no-port" is a region with no port at all.
   */
  blockedReason?: "land" | "no-port";
}

/** The suffix shown on a Station option a fleet cannot be ordered to. */
export function stationBlockedLabel(s: StationOption): string {
  if (s.allowed) return "";
  return s.blockedReason === "no-port"
    ? " (landlocked, no port)"
    : " (land region, fleets cannot be stationed here)";
}

/**
 * Naval and air command.
 *
 * Deliberately one screen for the whole force rather than a control buried in each war.
 * A fleet is not owned by a front: the decision a commander is actually making is where
 * to put a limited number of hulls and wings across every place that wants them, and that
 * decision is impossible to make while looking at one theatre at a time.
 *
 * Every posture shows what it does, in full, next to the choice. Naval and air missions
 * trade off in ways that are not guessable from their names: a carrier flying air patrol
 * is not blockading, and close air support flown into a contested sky loses the wing.
 */
export function NavairCommandClient({
  countryCode,
  positionId,
  formations,
  navalMissions,
  airMissions,
  stations,
  summary,
  supplyPreviews = {},
}: {
  supplyPreviews?: Record<string, Record<string, Advice>>;
  countryCode: string;
  positionId: string;
  summary: ForceSummary;
  formations: CommandFormation[];
  navalMissions: MissionOption[];
  airMissions: MissionOption[];
  stations: StationOption[];
}) {
  const router = useRouter();
  const [rows, setRows] = useState(formations);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [strikeDrafts, setStrikeDrafts] = useState<Record<string, string>>({});

  async function send(
    id: string,
    patch: { mission?: string; missionTarget?: string; station?: string }
  ): Promise<boolean> {
    setBusy(id);
    setError(null);
    setSaved(null);
    try {
      const res = await fetch(
        `/api/country/${countryCode}/executive/cabinet/${positionId}/navair/mission`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ unitId: id, ...patch }),
        }
      );
      const body = await res.json();
      if (!res.ok) {
        // Show the server's reason verbatim. It knows why, and paraphrasing it into
        // "something went wrong" is how a player ends up filing a ticket.
        setError(apiErrorText(body, "The order was refused."));
        return false;
      }
      setRows((prev) =>
        prev.map((r) =>
          r.id === id
            ? {
                ...r,
                mission: patch.mission ?? r.mission,
                missionTarget:
                  patch.mission !== undefined
                    ? (patch.missionTarget ?? null)
                    : (patch.missionTarget ?? r.missionTarget),
                station: patch.station ?? r.station,
              }
            : r
        )
      );
      setSaved(id);
      router.refresh();
      return true;
    } catch {
      setError("Could not reach the ministry. The order was not sent.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  if (!rows.length) {
    return (
      <div className="space-y-3">
        <p className="text-body text-muted">
          This country has no naval or air formations to command.
        </p>
      </div>
    );
  }

  const byStation = new Map<string, CommandFormation[]>();
  for (const r of rows) {
    const key = r.stationName;
    byStation.set(key, [...(byStation.get(key) ?? []), r]);
  }

  return (
    <div className="space-y-6">
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-error/40 bg-error/10 p-3.5 text-body text-error"
        >
          {error}
        </p>
      )}

      <p className="text-body-sm text-muted">
        This page lists the {rows.length} naval and air formations only. The defence office counts
        every unit, including land, marine and space units, so its unit total and average readiness
        are wider than this list.
      </p>

      {/* What this force is achieving, before any of the detail. A list of objects with
          dropdowns does not tell a commander what problem they are solving; this does. */}
      <Card>
        <h2 className="text-body-lg font-semibold text-foreground">Where you stand</h2>
        <ul className="mt-3 space-y-2 text-body text-foreground">
          <li>
            {summary.holding.length > 0 ? (
              <>
                You hold the water in{" "}
                {summary.holding.map((h) => `${h.region} (${formatPercent(h.pct, 0)})`).join(", ")}.
              </>
            ) : (
              <span className={toneText("warning")}>
                You do not control the sea anywhere. Fleets build control by sitting in water and
                holding an aggressive posture.
              </span>
            )}
          </li>

          {summary.atWar && summary.frontsWithoutAir.length > 0 && (
            <li className={toneText("warning")}>
              No close air support is reaching {summary.frontsWithoutAir.join(", ")}. Air wings in
              range set to Close Air Support add weight to the ground battle there.
            </li>
          )}

          <li className="text-muted">
            {summary.navalLots > 0 || summary.airLots > 0 ? (
              <>
                Arsenal: {formatCount(summary.navalLots)} naval and {formatCount(summary.airLots)}{" "}
                air lots in store. Materiel repairs a formation past the limit free repair reaches,
                wherever it is stationed.
              </>
            ) : (
              <>
                You have no naval or air materiel in store, so nothing can be repaired past the
                limit free repair reaches. Award a defence contract to a shipyard or an aircraft
                plant to build a stock.
              </>
            )}
          </li>

          {summary.starving > 0 && (
            <li className={toneText("loss")}>
              {summary.starving} formation{summary.starving === 1 ? " is" : "s are"} out of supply.
              Low supply reduces combat strength. Compare resupply locations below to find home or
              agreed bases with enough capacity, or add Airlift support.
            </li>
          )}
        </ul>
      </Card>

      <p className="text-body-sm text-muted">
        Orders are standing: a formation keeps its posture until you change it. Changes take effect
        at the next turn. Anything marked <span className="font-medium text-foreground">Auto</span>{" "}
        was posted by the staff and will keep being repositioned until you give it an order.
      </p>

      {[...byStation.entries()].map(([stationName, group]) => (
        <section key={stationName} className="space-y-3">
          <h2 className="text-body-lg font-semibold text-foreground">{stationName}</h2>
          <ul className="space-y-3">
            {group.map((f) => {
              const options = f.domain === "naval" ? navalMissions : airMissions;
              const selectedMission = strikeDrafts[f.id] ?? f.mission;
              const current = options.find((o) => o.key === selectedMission);
              return (
                <li
                  key={f.id}
                  className="rounded-xl border border-card-border bg-card p-4 shadow-card"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-body-lg font-semibold text-foreground">{f.name}</span>
                    <span className="flex items-center gap-2 text-body-sm text-muted">
                      <span>{f.type}</span>
                      {f.auto && (
                        <span className="rounded-md border border-card-border bg-card-elevated px-2 py-0.5 text-body-sm font-medium text-foreground">
                          Auto
                        </span>
                      )}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap gap-2 text-body-sm tabular-nums">
                    <span className="rounded-md border border-card-border bg-background/60 px-2.5 py-1 text-muted">
                      Condition{" "}
                      <span className="font-semibold text-foreground">
                        {formatPercent(f.integrity, 0)}
                      </span>
                    </span>
                    <span className="rounded-md border border-card-border bg-background/60 px-2.5 py-1 text-muted">
                      Readiness{" "}
                      <span className="font-semibold text-foreground">
                        {formatPercent(f.readiness, 0)}
                      </span>
                    </span>
                    <span
                      className={`rounded-md border border-card-border bg-background/60 px-2.5 py-1 ${
                        f.supply <= 25 ? toneText("loss") : "text-muted"
                      }`}
                    >
                      Supply{" "}
                      <span
                        className={`font-semibold ${
                          f.supply <= 25 ? toneText("loss") : "text-foreground"
                        }`}
                      >
                        {formatPercent(f.supply, 0)}
                      </span>
                    </span>
                  </div>

                  {f.warnings.length > 0 && (
                    <ul className="mt-2.5 space-y-1 text-body-sm">
                      {f.warnings.map((w) => (
                        <li
                          key={w.text}
                          className={`rounded-lg border px-3 py-1.5 ${
                            w.severity === "bad"
                              ? "border-error/40 bg-error/10 text-error"
                              : "border-warning/40 bg-warning/10 text-warning"
                          }`}
                        >
                          {w.text}
                        </li>
                      ))}
                    </ul>
                  )}

                  <p
                    className={`mt-2.5 text-body-sm ${
                      f.repair.mending ? toneText("gain") : "text-muted"
                    }`}
                  >
                    {f.repair.text}
                  </p>

                  <div className="mt-3 flex flex-wrap gap-3">
                    <label className="text-body-sm text-muted">
                      Orders
                      <select
                        className={FIELD_SELECT_CLASS}
                        value={selectedMission ?? ""}
                        disabled={busy === f.id}
                        onChange={(e) => {
                          const mission = e.target.value;
                          if (missionNeedsTarget(mission)) {
                            setSaved(null);
                            setError(null);
                            setStrikeDrafts((prev) => ({ ...prev, [f.id]: mission }));
                            return;
                          }
                          setStrikeDrafts((prev) => {
                            const next = { ...prev };
                            delete next[f.id];
                            return next;
                          });
                          void send(f.id, { mission });
                        }}
                      >
                        {!f.mission && <option value="">No orders</option>}
                        {options.map((o) => (
                          <option key={o.key} value={o.key}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    {selectedMission && missionNeedsTarget(selectedMission) && (
                      <label className="text-body-sm text-muted">
                        Target
                        <select
                          className={FIELD_SELECT_CLASS}
                          value={strikeDrafts[f.id] ? "" : (f.missionTarget ?? "")}
                          disabled={busy === f.id}
                          onChange={async (e) => {
                            const missionTarget = e.target.value;
                            if (!missionTarget) return;
                            const ok = await send(f.id, {
                              mission: selectedMission,
                              missionTarget,
                            });
                            if (ok) {
                              setStrikeDrafts((prev) => {
                                const next = { ...prev };
                                delete next[f.id];
                                return next;
                              });
                            }
                          }}
                        >
                          <option value="">Select target</option>
                          {stations.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <label className="text-body-sm text-muted">
                      Station
                      <select
                        className={FIELD_SELECT_CLASS}
                        value={f.station ?? ""}
                        disabled={busy === f.id}
                        onChange={(e) => send(f.id, { station: e.target.value })}
                      >
                        {stations.map((s) => (
                          <option
                            key={s.id}
                            value={s.id}
                            // A fleet cannot be ordered onto dry land. Disabling the option
                            // says so before the player tries, instead of after.
                            disabled={f.domain === "naval" && !s.allowed}
                          >
                            {s.name}
                            {f.domain === "naval" ? stationBlockedLabel(s) : ""}
                            {f.domain === "naval" && s.allowed && s.port !== undefined
                              ? ` (port rating ${s.port})`
                              : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <SupplyAdvice
                    naval={f.domain === "naval"}
                    advice={supplyPreviews[f.id]?.[f.station ?? ""]}
                    options={stations.flatMap((s) => {
                      const advice = supplyPreviews[f.id]?.[s.id];
                      return advice
                        ? [{ name: s.name, advice, allowed: f.domain === "air" || s.allowed }]
                        : [];
                    })}
                  />

                  {current && <p className="mt-2.5 text-body-sm text-muted">{current.desc}</p>}
                  {strikeDrafts[f.id] && (
                    <p className={`mt-1.5 text-body-sm ${toneText("warning")}`}>
                      Select a target region to send this strike order.
                    </p>
                  )}
                  {saved === f.id && (
                    <p className={`mt-1.5 text-body-sm ${toneText("gain")}`}>
                      Order sent. Effective next turn.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
