import type { ReactNode } from "react";

/**
 * Shared layout pieces for the central bank page. Sections are set apart by a
 * heading and spacing, not by cards or boxes inside boxes. `main` headings
 * carry the primary blocks of a tab; `aside` headings are smaller so the side
 * column reads as secondary. Headings are never muted.
 */
export function CentralBankSection({
  title,
  meta,
  action,
  level = "main",
  className = "",
  children,
}: {
  title: ReactNode;
  /** Short muted line under the heading (units, period, what the figures mean). */
  meta?: ReactNode;
  /** Right-aligned control or link beside the heading. */
  action?: ReactNode;
  level?: "main" | "aside";
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`min-w-0 ${className}`}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-card-border pb-1.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <span
            aria-hidden
            className="h-3 w-[3px] shrink-0 self-center rounded-full bg-primary/80"
          />
          <h2 className="break-words text-body font-semibold text-foreground">{title}</h2>
        </div>
        {action != null && <div className="flex flex-wrap items-center gap-1.5">{action}</div>}
      </div>
      {meta != null && <div className="mt-1.5 text-body-sm text-muted">{meta}</div>}
      <div className={level === "main" ? "mt-2.5" : "mt-2"}>{children}</div>
    </section>
  );
}

/** A labelled figure: a small muted label over a crisp foreground value. */
export function CentralBankFigure({
  label,
  value,
  hint,
  valueClassName = "text-foreground",
  size = "md",
}: {
  label: ReactNode;
  value: ReactNode;
  /** Small muted line under the value (period, unit, basis). */
  hint?: ReactNode;
  valueClassName?: string;
  size?: "md" | "lg";
}) {
  return (
    <div className="min-w-0">
      <div className="min-h-6 text-body-sm text-muted">{label}</div>
      <div
        className={`mt-0.5 break-words font-mono font-semibold tabular-nums ${
          size === "lg" ? "text-body-lg" : "text-body"
        } ${valueClassName}`}
      >
        {value}
      </div>
      {hint != null && <div className="mt-0.5 text-body-sm text-muted">{hint}</div>}
    </div>
  );
}

/** Table header cell: sentence case, dense corp scale, muted. */
export const CB_TH =
  "whitespace-nowrap border-b border-card-border px-2 py-1.5 text-left text-body-sm font-medium text-muted";

/** A dense label-and-value line matching the corporation page's KVRow rhythm. */
export function CentralBankRow({
  label,
  value,
  note,
  valueClassName = "text-foreground",
}: {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  valueClassName?: string;
}) {
  return (
    <div className="flex min-h-8 items-baseline justify-between gap-4 border-b border-card-border/60 py-1.5 last:border-b-0">
      <div className="min-w-0">
        <p
          className={`text-body-sm ${note != null ? "font-medium text-foreground" : "text-muted"}`}
        >
          {label}
        </p>
        {note != null && <p className="text-body-sm text-muted">{note}</p>}
      </div>
      <span className={`shrink-0 text-body-sm font-semibold tabular-nums ${valueClassName}`}>
        {value}
      </span>
    </div>
  );
}
