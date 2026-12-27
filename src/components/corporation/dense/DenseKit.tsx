"use client";

import styles from "./Statement.module.css";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useLocalCurrency } from "@/hooks/useLocalCurrency";
import { resolveCorpDisplayCurrency } from "@/lib/corporations/resolveCorpDisplayCurrency";
import type { FillRateBand } from "@/lib/corporations/financialFogOfWar";
import { ROW_ACCENT, type Tone } from "./InlineViz";
import { useCorpLedger } from "../ledger/LedgerContext";
import { ProportionBar } from "../ledger/ProportionBar";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { FILL_BAND_TEXT, fillBandSentence, fillBandShort, formatFillPercent } from "../fillBand";
import { Tooltip } from "@/components/ui/Tooltip";

/**
 * Shared building blocks for the corporation page's tabular layout.
 *
 * The page reads like a financial terminal: sections are separated by a rule
 * and a heading, not boxed; figures sit in tables at body size; colour is
 * spent only where it carries meaning (sign of a P&L figure, an error, the
 * active control). Anything here should stay theme-token driven so every
 * site theme renders it.
 */

export function DenseSection({
  id,
  title,
  meta,
  help,
  actions,
  children,
  className = "",
}: {
  id?: string;
  title: ReactNode;
  /** Short muted text after the title (units, counts, period). */
  meta?: ReactNode;
  /** Plain sentence behind the "?" next to the heading: what this shows and why it matters. */
  help?: string;
  /** Right-aligned controls in the heading row. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const ledger = useCorpLedger();
  return (
    <section id={id} className={`min-w-0 scroll-mt-24 ${className}`}>
      <div
        className={`flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1 ${
          ledger ? "border-b-2 border-foreground pb-2" : "border-b border-card-border pb-1.5"
        }`}
      >
        {/* The meta sits beside the heading, not inside it, so the heading's
            accessible name is just the title. */}
        <div className="flex min-w-0 items-baseline gap-2">
          {!ledger && (
            <span
              aria-hidden
              className="h-3 w-[3px] shrink-0 self-center rounded-full bg-primary/80"
            />
          )}
          <h2
            className={`truncate font-semibold text-foreground ${
              ledger ? "text-body-lg tracking-tight" : "text-body"
            }`}
          >
            {title}
          </h2>
          {help != null && (
            <Tooltip
              content={help}
              label={`About ${typeof title === "string" ? title.toLowerCase() : "this section"}`}
            />
          )}
          {meta != null && <span className="text-body-sm text-muted">{meta}</span>}
        </div>
        {actions != null && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
      </div>
      <div className="pt-1">{children}</div>
    </section>
  );
}

/** One label / value line. Used inside `KVList`. */
export function KVRow({
  label,
  value,
  hint,
  action,
  title,
  mono = true,
  lead = false,
  accent,
  mark,
}: {
  label: ReactNode;
  value: ReactNode;
  /** Small muted text under or beside the value (change, unit, basis). */
  hint?: ReactNode;
  /** Inline control (link or small button) at the end of the row. */
  action?: ReactNode;
  title?: string;
  /** Figures render in Geist Mono (design system tenet 2); pass false for words. */
  mono?: boolean;
  /** A headline figure: larger value, so the row reads first in its list. */
  lead?: boolean;
  /** Left rule and soft wash in this tone, for a row that carries a verdict. */
  accent?: Tone;
  /** Inline mark (bar, gauge) drawn before the value. */
  mark?: ReactNode;
}) {
  const ledger = useCorpLedger();
  return (
    <div
      className={`flex items-center justify-between gap-3 ${
        ledger ? "" : "border-b border-card-border/60 last:border-b-0"
      } ${lead ? "min-h-10 py-1.5" : "min-h-8 py-1"} ${
        accent ? `-ml-2 border-l-2 pl-2 ${ROW_ACCENT[accent]}` : ""
      }`}
      title={title}
    >
      <dt
        // Labels wrap onto a second line rather than truncating; the figure
        // beside them never shrinks. The label keeps a minimum width so a long
        // note beside the figure wraps instead of squeezing the label to one
        // letter per line.
        className={`min-w-[6.5rem] break-words text-body-sm leading-tight ${lead ? "text-foreground/80" : "text-muted"} ${
          ledger ? "shrink" : ""
        }`}
      >
        {label}
      </dt>
      {ledger && (
        <span
          aria-hidden
          data-ledger-leader
          className="min-w-3 flex-1 -translate-y-1 self-end border-b border-dotted border-card-border"
        />
      )}
      {/* A headline row puts its note under the figure: beside it, the larger
          figure plus the note squeezed both the label and the value into an
          ellipsis in narrow columns. */}
      <dd
        className={`flex min-w-0 justify-end text-right ${
          lead && hint != null
            ? "flex-col items-end gap-0 shrink-0"
            : "flex-wrap items-center gap-x-2"
        }`}
      >
        {mark}
        <span
          // A figure never truncates; the label gives way first (it keeps its
          // full text on hover through the row title where one is set).
          className={`whitespace-nowrap font-medium tabular-nums text-foreground ${
            lead ? "text-body font-semibold tracking-tight" : "text-body-sm"
          } ${mono ? "font-mono" : ""}`}
        >
          {value}
        </span>
        {hint != null && (
          <span className="min-w-0 font-mono text-body-sm tabular-nums text-muted">{hint}</span>
        )}
        {action}
      </dd>
    </div>
  );
}

export function KVList({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <dl className={`min-w-0 ${className}`}>{children}</dl>;
}

/** Table header cell. `align` defaults to left; numeric columns pass "right". */
export function Th({
  children,
  align = "left",
  className = "",
  title,
  onClick,
  sorted,
}: {
  children?: ReactNode;
  align?: "left" | "right" | "center";
  className?: string;
  title?: string;
  onClick?: () => void;
  /** Sort indicator for a clickable header. */
  sorted?: "asc" | "desc" | null;
}) {
  const ledger = useCorpLedger();
  const alignClass =
    align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";
  const content =
    onClick != null ? (
      <button
        type="button"
        onClick={onClick}
        className={`inline-flex items-center gap-1 hover:text-foreground ${
          ledger ? "uppercase tracking-[0.1em]" : ""
        } ${align === "right" ? "flex-row-reverse" : ""} ${sorted ? "text-foreground" : ""}`}
      >
        <span>{children}</span>
        <span aria-hidden className="w-2 text-body-sm">
          {sorted === "asc" ? "▲" : sorted === "desc" ? "▼" : ""}
        </span>
      </button>
    ) : (
      children
    );
  return (
    <th
      scope="col"
      title={title}
      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
      className={`whitespace-nowrap border-b border-card-border px-2 py-1.5 font-medium text-muted ${
        ledger ? "text-body-sm uppercase tracking-[0.1em]" : "text-body-sm"
      } ${alignClass} ${className}`}
    >
      {content}
    </th>
  );
}

export function Td({
  children,
  align = "left",
  className = "",
  title,
  colSpan,
  numeric = align === "right",
  wrap = false,
}: {
  children?: ReactNode;
  align?: "left" | "right" | "center";
  className?: string;
  title?: string;
  colSpan?: number;
  /**
   * Figures render in Geist Mono (design system tenet 2). Right-aligned cells
   * are figures unless they hold controls or words; pass false for those.
   */
  numeric?: boolean;
  /** Let a cell of words or links wrap; figures stay on one line. */
  wrap?: boolean;
}) {
  const alignClass =
    align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";
  return (
    <td
      title={title}
      colSpan={colSpan}
      className={`${wrap ? "" : "whitespace-nowrap"} border-b border-card-border/60 px-2 py-1.5 text-body-sm tabular-nums ${numeric ? "font-mono" : ""} ${alignClass} ${className}`}
    >
      {children}
    </td>
  );
}

/**
 * Financial statement table: line, amount, share of revenue, note. The amount
 * and share columns are figures (Geist Mono); the note column hides on small
 * screens and the share column on phones.
 */
export function StatementTable({ children }: { children: ReactNode }) {
  return (
    <div className={styles.frame}>
      <table className="w-full border-collapse">
        <thead className="sr-only">
          <tr>
            <th>Line</th>
            <th>Amount</th>
            <th>Share of revenue</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function StatementLine({
  label,
  amount,
  pct,
  note,
  strong,
  indent,
  amountClass = "text-foreground",
  title,
}: {
  label: ReactNode;
  amount: ReactNode;
  pct?: string | null;
  note?: ReactNode;
  strong?: boolean;
  indent?: boolean;
  amountClass?: string;
  title?: string;
}) {
  const ledger = useCorpLedger();
  // In the ledger the share of revenue also draws as a bar; its magnitude is
  // what matters, the sign is already in the amount.
  const share = pct != null ? Math.abs(Number.parseFloat(pct)) : NaN;
  return (
    <tr className={`${styles.line} ${strong ? "font-semibold" : ""}`} title={title}>
      <td
        className={`border-b border-card-border/60 py-1.5 pr-2 text-body-sm ${
          indent ? "pl-4 text-muted" : "text-foreground"
        }`}
      >
        {label}
      </td>
      <td
        className={`whitespace-nowrap border-b border-card-border/60 px-2 py-1.5 text-right font-mono text-body-sm tabular-nums ${amountClass}`}
      >
        {amount}
      </td>
      <td className="whitespace-nowrap border-b border-card-border/60 px-2 py-1.5 text-right font-mono text-body-sm tabular-nums text-muted">
        {pct && (
          <span aria-hidden="true" className={styles.share}>
            Share of revenue{" "}
          </span>
        )}
        {ledger && Number.isFinite(share) ? (
          <span className="inline-flex items-center justify-end gap-2">
            <ProportionBar pct={share} tone="muted" className="w-14" />
            {pct}
          </span>
        ) : (
          (pct ?? "")
        )}
      </td>
      <td className="border-b border-card-border/60 py-1.5 pl-2 text-body-sm text-muted">{note}</td>
    </tr>
  );
}

export function StatementGroup({ children }: { children: ReactNode }) {
  return (
    <tr>
      <td colSpan={4} className="pb-1 pt-3 text-body-sm font-medium text-muted">
        {children}
      </td>
    </tr>
  );
}

/**
 * Scroll wrapper so a wide table never widens the page on a phone. Positioned,
 * so absolutely placed content inside (screen-reader-only labels) is clipped
 * with the table instead of stretching the document.
 */
export function TableScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const max = el.scrollWidth - el.clientWidth;
      const next = { left: el.scrollLeft > 2, right: max - el.scrollLeft > 2 };
      setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    // The table inside is replaced when its data loads (skeleton, then rows),
    // so watch for content changes as well as size, and re-check after fonts.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(measure);
    mo?.observe(el, { childList: true, subtree: true, characterData: true });
    const late = window.setTimeout(measure, 600);
    return () => {
      el.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      ro?.disconnect();
      mo?.disconnect();
      window.clearTimeout(late);
    };
  }, []);
  // A visible cue on whichever edge still hides columns: a shade plus an arrow,
  // drawn over the table so row backgrounds cannot cover it.
  const cue = (side: "left" | "right") => (
    <span
      aria-hidden
      data-scroll-cue={side}
      className={`pointer-events-none absolute inset-y-0 z-10 flex w-10 items-center ${
        side === "right"
          ? "right-0 justify-end bg-gradient-to-l from-card via-card/80 to-transparent"
          : "left-0 justify-start bg-gradient-to-r from-card via-card/80 to-transparent"
      }`}
    >
      <span className="flex h-6 w-6 items-center justify-center rounded-full border border-card-border bg-card-elevated text-body leading-none text-foreground shadow-card">
        {side === "right" ? "›" : "‹"}
      </span>
    </span>
  );
  return (
    <div className="relative -mx-2">
      <div ref={ref} className="relative overflow-x-auto px-2">
        {children}
      </div>
      {edges.left && cue("left")}
      {edges.right && cue("right")}
    </div>
  );
}

export function SmallButton({
  children,
  onClick,
  disabled,
  tone = "default",
  type = "button",
  title,
  ariaLabel,
  "aria-expanded": ariaExpanded,
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  tone?: "default" | "primary" | "danger";
  type?: "button" | "submit";
  title?: string;
  ariaLabel?: string;
  "aria-expanded"?: boolean;
  className?: string;
}) {
  const ledger = useCorpLedger();
  const toneClass =
    tone === "primary"
      ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
      : tone === "danger"
        ? "border-error/50 text-error hover:bg-error/10"
        : "border-card-border text-foreground hover:bg-card-elevated";
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded}
      className={`inline-flex h-8 shrink-0 items-center justify-center gap-1 border px-2.5 font-sans text-body-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        ledger ? "rounded-[calc(var(--corp-rad)-2px)]" : "rounded-md"
      } ${toneClass} ${className}`}
    >
      {children}
    </button>
  );
}

/** Compact segmented control (period toggles, presets). */
export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  disabled,
}: {
  options: ReadonlyArray<{ value: T; label: ReactNode; title?: string }>;
  value: T | null;
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`${PILL_TRACK} max-w-full flex-wrap border border-card-border`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={active}
            title={opt.title}
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={`h-7 min-w-0 px-2.5 text-body-sm tabular-nums disabled:opacity-50 ${pillClass(active)}`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** One-line result text after an action. No box: the colour is the signal. */
export function InlineStatus({
  message,
  tone,
  className = "",
}: {
  message: string | null | undefined;
  tone: "success" | "error" | "muted";
  className?: string;
}) {
  if (!message) return null;
  const toneClass =
    tone === "success" ? "text-success" : tone === "error" ? "text-error" : "text-muted";
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className={`text-body-sm ${toneClass} ${className}`}
    >
      {message}
    </p>
  );
}

/** Text tone for a signed P&L figure. Zero stays neutral. */
export function signTone(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value === 0) return "text-foreground";
  return value > 0 ? "text-success" : "text-error";
}

/**
 * Fill rate as table text. The band colour is the one thing a CEO scans a
 * long sector list for, so it is the only coloured cell in the row. Rivals
 * get the band word, never the exact rate.
 */
export function FillText({
  fill,
  band,
}: {
  fill: number | null | undefined;
  band: FillRateBand | null | undefined;
}) {
  if (band == null) {
    return (
      <span className="text-muted" title="Produced nothing last turn, so there is no fill rate.">
        n/a
      </span>
    );
  }
  const exact = fill != null && Number.isFinite(fill);
  return (
    <span
      className={`font-medium ${FILL_BAND_TEXT[band]}`}
      title={`${fillBandSentence(band)}. Fill rate is the share of output that sold.`}
    >
      {exact ? formatFillPercent(fill) : fillBandShort(band)}
    </span>
  );
}

/** Minimal line sparkline: one stroke, no fill, no glow. */
export function MiniSparkline({
  data,
  width = 96,
  height = 24,
  label,
}: {
  data: number[];
  width?: number;
  height?: number;
  label?: string;
}) {
  if (data.length < 2) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const points = data
    .map((v, i) => {
      const x = (i / (data.length - 1)) * width;
      const y = height - 2 - ((v - min) / span) * (height - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const up = data[data.length - 1] >= data[0];
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={up ? "text-success" : "text-error"}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.25}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Money formatting for figures stored in the corporation's own currency, on top
 * of `useLocalCurrency` (local -> anchor -> the viewer's display currency).
 * Adds a signed amount for P&L lines, and share prices in the listing currency.
 */
export function useCorpMoney(
  liquidCurrencyCode: string | null | undefined,
  countryId?: string | null
) {
  const { formatListingPrice, formatPrice } = useCurrency();
  const code = resolveCorpDisplayCurrency({ liquidCurrencyCode, countryId });
  const local = useLocalCurrency(code);
  const fmtSigned = (amount: number) =>
    `${amount > 0 ? "+" : amount < 0 ? "-" : ""}${local.fmtAmount(Math.abs(amount))}`;
  /** A share trades in its listing currency, whatever the viewer's display preference. */
  const fmtPrice = (amount: number) =>
    code ? formatListingPrice(amount, code) : formatPrice(amount, code);
  return {
    code,
    toAnchor: local.toAnchor,
    fmt: local.fmtAmount,
    fmtFull: local.fmtFull,
    fmtSigned,
    fmtPrice,
  };
}
