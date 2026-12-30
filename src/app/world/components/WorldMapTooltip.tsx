import type { MapTooltipAccessTone } from "../worldMetricHighlight";

interface WorldMapTooltipProps {
  countryLabel: string;
  position: { x: number; y: number };
  access: { label: string; tone: MapTooltipAccessTone; econOnly?: boolean };
  /** When a metric / party / corps / score filter is active */
  filterHighlight?: { label: string; value: string } | null;
  corpsCount?: number;
  showClickHint?: boolean;
  /** Overrides the default "Click to enter" line while comparison mode is on. */
  clickHint?: string;
  /** Shows an "At war" badge when the hovered country is in an active conflict. */
  isAtWar?: boolean;
}

/** Availability labels arrive title-cased from the shared resolver; the tooltip reads them in sentence case. */
const SENTENCE_CASE_STATUS: Record<string, string> = {
  "Beta Access": "Beta access",
  "Econ-Only": "Econ-only",
  "Under Development": "Under development",
};

/**
 * The /world globe's hover card: a solid panel with the nation, its status as a
 * word, and the active filter's figure. A plain counterpart of `MapTooltip`,
 * which the landing globe still uses unchanged.
 */
export default function WorldMapTooltip({
  countryLabel,
  position,
  access,
  filterHighlight,
  corpsCount,
  showClickHint,
  clickHint,
  isAtWar,
}: WorldMapTooltipProps) {
  return (
    <div
      className="pointer-events-none absolute z-20 flex min-w-[160px] max-w-[240px] flex-col gap-1 rounded-lg border border-card-border bg-card px-3 py-2.5 text-body-sm text-foreground shadow-panel"
      style={{
        left: position.x + 20,
        top: position.y - 20,
        transform: "translateY(-50%)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-body font-semibold">{countryLabel}</span>
        {isAtWar && (
          <span className="rounded-full border border-danger/50 bg-danger/15 px-1.5 py-0.5 text-body-sm font-semibold uppercase tracking-wide text-danger">
            At war
          </span>
        )}
      </div>
      <span className="text-muted">{SENTENCE_CASE_STATUS[access.label] ?? access.label}</span>
      {access.econOnly && (
        <span className="text-muted">Browse every page. You cannot act here yet.</span>
      )}
      {filterHighlight && (
        <span className="text-muted">
          {filterHighlight.label}:{" "}
          <span className="font-semibold tabular-nums text-foreground">
            {filterHighlight.value}
          </span>
        </span>
      )}
      {corpsCount !== undefined && corpsCount > 0 && (
        <span className="text-muted">
          {corpsCount} {corpsCount === 1 ? "corporation" : "corporations"}
        </span>
      )}
      {showClickHint && <span className="text-muted">{clickHint ?? "Click to enter"}</span>}
    </div>
  );
}
