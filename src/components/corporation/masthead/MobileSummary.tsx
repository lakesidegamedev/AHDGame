import type { FigureCell } from "../ledger/FiguresGrid";

/**
 * Phone-only digest of the figures strip: four headline figures and a button
 * that opens the full strip in place.
 */
export function MobileSummary({
  cells,
  total,
  open,
  onToggle,
  controlsId,
  desktopCompact = false,
}: {
  cells: FigureCell[];
  total: number;
  open: boolean;
  onToggle: () => void;
  controlsId: string;
  desktopCompact?: boolean;
}) {
  if (total === 0) return null;
  return (
    <div className={desktopCompact ? "flex flex-col gap-2.5" : "flex flex-col gap-2.5 lg:hidden"}>
      {cells.length > 0 && (
        <dl
          className={`m-0 grid grid-cols-2 gap-px overflow-hidden rounded-[var(--corp-rad,6px)] border border-card-border bg-card-border ${
            desktopCompact ? "lg:grid-cols-4" : ""
          }`}
        >
          {cells.map((c) => (
            <div
              key={c.key}
              className="flex min-w-0 flex-col gap-1 bg-background px-3 py-2.5"
              title={c.title}
            >
              <dt className="truncate text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                {c.label}
              </dt>
              <dd className="m-0 truncate font-mono text-body-lg font-semibold tabular-nums text-foreground">
                {c.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={controlsId}
        onClick={onToggle}
        className="inline-flex min-h-8 items-center justify-center self-start rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-3 text-body-sm font-semibold text-foreground hover:bg-card-elevated"
      >
        {open ? "Fewer figures" : `All ${total} figures`}
      </button>
    </div>
  );
}
