"use client";

import { Tooltip } from "@/components/ui/Tooltip";
import type { SectorRow, UnionDetail } from "./unionTypes";
import {
  SECTOR_STATUS_FILTER_LABEL,
  sectorHolding,
  sectorStatus,
  type SectorStatus,
} from "./unionSectorTable";

export function StanceBadge({ stance }: { stance: "endorse" | "oppose" }) {
  return (
    <span
      className={`rounded-md px-2 py-0.5 text-body-sm font-medium ${
        stance === "endorse" ? "bg-success/15 text-success" : "bg-error/15 text-error"
      }`}
    >
      {stance === "endorse" ? "Endorsed" : "Opposed"}
    </span>
  );
}

/**
 * Result line for one targeted sector drive. A lost raid is a real outcome
 * the server reports as a success (the spend stands), so it has to be said
 * plainly rather than shown as "Done.".
 */
export function describeOrganizeSectorResult(
  data: { wasRaid?: unknown; won?: unknown; unionization?: unknown },
  shopName: string
): { ok: boolean; text: string } {
  const pct = typeof data.unionization === "number" ? data.unionization.toFixed(1) : null;
  if (data.wasRaid === true && data.won === false) {
    return {
      ok: false,
      text: `The raid on ${shopName} failed: the rival union kept the shop. The drive's cost is spent.`,
    };
  }
  if (data.wasRaid === true) {
    return {
      ok: true,
      text: `Raid won: ${shopName} now belongs to this union${pct ? ` at ${pct}% unionized` : ""}.`,
    };
  }
  return {
    ok: true,
    text: `Organized ${shopName}${pct ? `: now ${pct}% unionized` : ""}.`,
  };
}

/** Body of `POST /api/unions/[id]/organize-sectors`. */
export interface OrganizeBatchResponse {
  completed: number;
  requested: number;
  stopped: { sectorId: string; status: number; error: string } | null;
  results: Array<
    | { sectorId: string; ok: true; wasRaid?: boolean; won?: boolean }
    | { sectorId: string; ok: false; error: string }
  >;
}

/** One line for a batch of drives: what landed, what each raid did, and what stopped it. */
export function describeOrganizeBatchResult(
  data: OrganizeBatchResponse,
  shopName: (sectorId: string) => string
): { ok: boolean; text: string } {
  const landed = data.results.filter(
    (r): r is Extract<OrganizeBatchResponse["results"][number], { ok: true }> => r.ok
  );
  const raidsLost = landed.filter((r) => r.wasRaid === true && r.won === false).length;
  const raidsWon = landed.filter((r) => r.wasRaid === true && r.won !== false).length;
  const organized = landed.length - raidsLost - raidsWon;
  const parts = [
    organized > 0 && `${organized} organized`,
    raidsWon > 0 && `${raidsWon} ${raidsWon === 1 ? "raid" : "raids"} won`,
    raidsLost > 0 && `${raidsLost} ${raidsLost === 1 ? "raid" : "raids"} lost, cost spent`,
  ].filter(Boolean);
  const head = `Ran ${data.completed} of ${data.requested} drives${
    parts.length > 0 ? `: ${parts.join(", ")}` : ""
  }.`;
  const stop = data.stopped
    ? ` Stopped at ${shopName(data.stopped.sectorId)}: ${data.stopped.error}`
    : "";
  return { ok: data.stopped == null && raidsLost === 0, text: `${head}${stop}` };
}

/**
 * Overview summary of the union's shops by strike status. Each line opens the
 * Sectors tab already filtered to those shops.
 */
export function UnionAtAGlance({
  unionId,
  sectors,
  demandedWageLevel,
  onOpenSectors,
}: {
  unionId: string;
  sectors: SectorRow[];
  demandedWageLevel: number | null;
  onOpenSectors: (status: SectorStatus | "") => void;
}) {
  if (sectors.length === 0) return null;
  const byStatus = new Map<SectorStatus, number>();
  for (const s of sectors) {
    const status = sectorStatus(s);
    byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
  }
  const held = sectors.filter((s) => sectorHolding(s, unionId) === "ours").length;
  const rival = sectors.filter((s) => sectorHolding(s, unionId) === "rival").length;
  const short = sectors.filter((s) => s.wageGap != null && s.wageGap > 0).length;
  const statusOrder: SectorStatus[] = [
    "ready",
    "striking",
    "agreement",
    "cooldown",
    "underorganized",
  ];
  const total = sectors.length;
  const unrep = total - held - rival;
  const statusDotClass: Record<SectorStatus, string> = {
    ready: "bg-success",
    striking: "bg-error",
    agreement: "bg-info",
    cooldown: "bg-warning",
    underorganized: "bg-muted",
  };
  return (
    <section className="space-y-4 rounded-xl border border-card-border bg-card p-5 shadow-card">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
          Shops at a glance
        </h2>
        <span className="font-mono text-body-sm tabular-nums text-muted">
          {total} {total === 1 ? "shop" : "shops"}
        </span>
      </div>
      <div className="space-y-2">
        <div
          className="flex h-2 w-full overflow-hidden rounded-full bg-card-border/70"
          role="img"
          aria-label="Shop representation breakdown"
        >
          {held > 0 && (
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${(held / total) * 100}%` }}
              title={`Held by this union: ${held}`}
            />
          )}
          {rival > 0 && (
            <div
              className="h-full bg-warning transition-all"
              style={{ width: `${(rival / total) * 100}%` }}
              title={`Held by rivals: ${rival}`}
            />
          )}
          {unrep > 0 && (
            <div
              className="h-full bg-muted/40 transition-all"
              style={{ width: `${(unrep / total) * 100}%` }}
              title={`Unrepresented: ${unrep}`}
            />
          )}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-body-sm text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-primary" />
            Ours: <strong className="font-mono text-foreground">{held}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-warning" />
            Rival: <strong className="font-mono text-foreground">{rival}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-muted/50" />
            Unrepresented: <strong className="font-mono text-foreground">{unrep}</strong>
          </span>
        </div>
      </div>
      <p className="text-body-sm text-muted">
        {total} {total === 1 ? "shop" : "shops"} in this industry: this union holds {held}, rival
        unions hold {rival}, and {unrep} {unrep === 1 ? "has" : "have"} no union yet.
        {demandedWageLevel != null &&
          ` ${short} ${short === 1 ? "pays" : "pay"} less than the public wage claim.`}
      </p>
      <ul className="flex flex-wrap gap-2">
        {statusOrder.map((status) => {
          const count = byStatus.get(status) ?? 0;
          if (count === 0) return null;
          return (
            <li key={status}>
              <button
                type="button"
                onClick={() => onOpenSectors(status)}
                className="inline-flex items-center gap-2 rounded-lg border border-card-border bg-background/60 px-3 py-1.5 text-body-sm font-medium transition-colors hover:bg-card-elevated"
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass[status]}`} />
                <span className="font-mono tabular-nums text-foreground">{count}</span>
                <span className="text-muted">
                  {SECTOR_STATUS_FILTER_LABEL[status].toLowerCase()}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Outcome of the last union action, success or the server's reason for refusing. */
/**
 * Success line for an underground drive response. Reports the gain and the
 * vague heat bracket, never exact heat (the server never sends it).
 */
export function describeUndergroundResult(data: {
  strengthGain?: unknown;
  heatText?: unknown;
  status?: unknown;
  crisisExtended?: unknown;
}): string {
  const gain = typeof data.strengthGain === "number" ? data.strengthGain : null;
  const heat =
    data.heatText === "cold" || data.heatText === "warm" || data.heatText === "hot"
      ? data.heatText
      : "warm";
  const base =
    gain != null
      ? `Cell work done: +${gain} underground strength. Running ${heat}.`
      : `Cell work done. Running ${heat}.`;
  const exposure =
    data.status === "exposed" ? " Exposed: gains run at half pace until the cell goes dark." : "";
  const resistance =
    data.crisisExtended === true ? " The wildcat strike gained one turn of resistance." : "";
  return `${base}${exposure}${resistance}`;
}

const UNDERGROUND_STATUS_COPY: Record<
  "dark" | "suspected" | "exposed",
  { label: string; toneClass: string }
> = {
  dark: { label: "Operating in the dark", toneClass: "text-muted" },
  suspected: { label: "Drawing attention", toneClass: "text-warning" },
  exposed: { label: "Exposed", toneClass: "text-error" },
};

const UNDERGROUND_HEAT_COPY: Record<"cold" | "warm" | "hot", string> = {
  cold: "Cold",
  warm: "Warm",
  hot: "Hot",
};

/**
 * The rank-and-file loop under a ban. Replaces the legal organize panel on
 * suspended unions: two drive modes (quiet cell work vs mass drive), a vague
 * heat readout, and the shadow pool that converts at half on repeal.
 */
export function UndergroundOrganizePanel({
  countryName,
  underground,
  currentTurn,
  myActions,
  actionPending,
  result,
  onDrive,
}: {
  countryName: string;
  underground: NonNullable<UnionDetail["underground"]>;
  currentTurn: number;
  myActions: number | null;
  actionPending: boolean;
  result: { ok: boolean; text: string } | null;
  onDrive: (mode: "quiet" | "mass") => void;
}) {
  const status = underground.status ? UNDERGROUND_STATUS_COPY[underground.status] : null;
  const exposed = underground.status === "exposed";
  const quietGain = exposed ? underground.quietGain / 2 : underground.quietGain;
  const massGain = exposed ? underground.massGain / 2 : underground.massGain;
  const cannotAfford = myActions != null && myActions < underground.actionCost;
  const actionsLoading = myActions == null;
  const exposedTurnsLeft =
    underground.status === "exposed" && underground.exposedUntilTurn != null
      ? Math.max(0, underground.exposedUntilTurn - currentTurn + 1)
      : 0;
  return (
    <section className="space-y-4 rounded-xl border border-card-border bg-card p-5">
      <div className="flex items-center gap-3">
        <h2 className="text-body font-semibold text-muted">Organize underground</h2>
        <div className="h-px flex-1 bg-card-border" />
      </div>

      <p className="text-body text-muted">
        The ban froze this union&apos;s treasury and leadership, but the cells kept meeting. Anyone
        in {countryName} can run quiet cell work or a loud mass drive. Both build hidden strength
        that converts to legal strength at half if the ban is ever repealed. Noise brings attention:
        loud stretches get noticed, and an exposed cell builds at half pace. Strong mass drives can
        prolong a live wildcat crisis by one turn per drive.
      </p>

      <div className="flex flex-wrap gap-4 text-body">
        <div>
          <span className="text-muted">Built underground:</span>{" "}
          <span className="font-semibold tabular-nums">
            {underground.strength == null
              ? "Hidden until you organize"
              : Math.round(underground.strength)}
          </span>
        </div>
        <div>
          <span className="text-muted">Status:</span>{" "}
          <span className={`font-semibold ${status?.toneClass ?? ""}`}>
            {status?.label ?? "Unknown"}
          </span>
          {exposedTurnsLeft > 0 && (
            <span className="text-muted"> · {exposedTurnsLeft} turns left</span>
          )}
        </div>
      </div>

      {/* Heat is vague by design: the server never sends the number, only the bracket. */}
      <div className="space-y-1">
        <div
          className="flex gap-1"
          role="img"
          aria-label={`Heat: ${underground.heatText ?? "unknown"}`}
        >
          {(Object.keys(UNDERGROUND_HEAT_COPY) as ("cold" | "warm" | "hot")[]).map((level) => {
            const active = underground.heatText === level;
            const tone =
              level === "cold"
                ? "border-success/30 bg-success/10 text-success"
                : level === "warm"
                  ? "border-warning/30 bg-warning/10 text-warning"
                  : "border-error/30 bg-error/10 text-error";
            return (
              <span
                key={level}
                className={`rounded-md border px-2 py-0.5 text-body-sm font-semibold ${
                  active ? tone : "border-card-border bg-card-elevated text-muted"
                }`}
              >
                {UNDERGROUND_HEAT_COPY[level]}
              </span>
            );
          })}
        </div>
        <p className="text-body-sm text-muted">
          You never see the exact number. Quiet work and idle turns cool the trail.
        </p>
      </div>

      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1">
          <button
            type="button"
            aria-describedby="underground-action-cost underground-quiet-effect"
            disabled={actionPending || actionsLoading || cannotAfford}
            onClick={() => onDrive("quiet")}
            className="w-fit rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-95 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
          >
            Quiet cell work
          </button>
          <span id="underground-quiet-effect" className="text-body-sm text-muted">
            +{quietGain} strength · low heat{exposed && " · halved while exposed"}
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <button
            type="button"
            aria-describedby="underground-action-cost underground-mass-effect"
            disabled={actionPending || actionsLoading || cannotAfford}
            onClick={() => onDrive("mass")}
            className="w-fit rounded-lg border border-card-border px-4 py-2 text-body font-medium transition-colors hover:bg-card-elevated disabled:opacity-50"
          >
            Mass drive
          </button>
          <span id="underground-mass-effect" className="text-body-sm text-muted">
            +{massGain} strength · high heat
            {exposed && " · halved while exposed"}
          </span>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <span id="underground-action-cost" className="text-body-sm text-muted">
          Costs {underground.actionCost} action points
          {actionsLoading ? " · checking your action points" : ` · you have ${myActions}`} · one
          drive per turn
        </span>
        {cannotAfford && (
          <span className="text-body-sm font-medium text-error">
            Not enough action points. They refresh each turn.
          </span>
        )}
      </div>

      <ActionResult result={result} />
    </section>
  );
}

export function ActionResult({ result }: { result: { ok: boolean; text: string } | null }) {
  if (!result) return null;
  return (
    <p
      // A refusal is an error, not a status update: screen readers should
      // interrupt for it rather than queue it behind whatever else is talking.
      role={result.ok ? "status" : "alert"}
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-body font-medium ${
        result.ok
          ? "border-success/30 bg-success/10 text-success"
          : "border-error/30 bg-error/10 text-error"
      }`}
    >
      <span aria-hidden>{result.ok ? "✓" : "⚠"}</span>
      <span>{result.text}</span>
    </p>
  );
}

export function StatCell({
  label,
  value,
  hint,
  sub,
}: {
  label: string;
  value: string;
  hint?: string;
  /** Plain-language reading of the number, printed under it. */
  sub?: { label: string; toneClass: string };
}) {
  return (
    // Tooltip rather than a title attribute: native tooltips never fire on
    // touch, which is where these stats were being misread.
    <div className="flex min-w-0 flex-col bg-card px-4 py-3 sm:px-5">
      <span className="inline-flex items-center gap-1 text-body-sm font-medium uppercase leading-tight tracking-[0.06em] text-muted">
        <span>{label}</span>
        {hint && <Tooltip content={hint} label={`What ${label} means`} />}
      </span>
      <span className="mt-0.5 font-mono text-body-lg font-bold tabular-nums text-foreground">
        {value}
      </span>
      {sub && <span className={`text-body-sm font-medium ${sub.toneClass}`}>{sub.label}</span>}
    </div>
  );
}
