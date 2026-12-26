"use client";

/**
 * Small shared building blocks for the character creator. Kept local to the
 * route: these are creator-specific compositions of existing tokens, not
 * candidates for `@/components/ui`.
 */

import type { ReactNode } from "react";
import { Check } from "lucide-react";

/** Field caption used above every control in the creator. */
export function FieldCaption({
  children,
  required,
  hint,
}: {
  children: ReactNode;
  required?: boolean;
  hint?: ReactNode;
}) {
  return (
    <div className="mb-2 flex items-baseline justify-between gap-3">
      <span className="text-body-sm font-semibold text-foreground">
        {children}
        {required && <span className="text-error"> *</span>}
      </span>
      {hint && <span className="text-body-sm text-muted">{hint}</span>}
    </div>
  );
}

/**
 * A numbered step panel used in the all-steps flow.
 *
 * The marker always shows the step number. Completion is a state of the
 * number (success colouring plus a "Done" tag), never a replacement for it,
 * so the player can always tell which step they are on and how many exist.
 */
export function StepPanel({
  step,
  title,
  subtitle,
  complete,
  disabled,
  children,
}: {
  step: number;
  title: string;
  subtitle?: string;
  complete?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={`creator-step-${step}`}
      className={`overflow-hidden rounded-2xl border bg-card shadow-card transition-opacity ${
        disabled ? "pointer-events-none border-card-border/50 opacity-45" : "border-card-border"
      }`}
    >
      <header className="flex items-start gap-3 border-b border-card-border/70 bg-card-muted/40 px-5 py-4">
        <span
          aria-hidden
          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border font-mono text-body-sm font-bold ${
            complete
              ? "border-success/40 bg-success/15 text-success"
              : "border-card-border bg-card text-muted"
          }`}
        >
          {step}
        </span>
        <div className="min-w-0">
          <h2
            id={`creator-step-${step}`}
            className="flex flex-wrap items-center gap-2 text-heading font-bold leading-tight tracking-tight"
          >
            {title}
            {complete && (
              <span className="inline-flex items-center gap-1 rounded-full border border-success/40 bg-success/10 px-2 py-0.5 font-mono text-body-sm font-semibold uppercase tracking-[0.1em] text-success">
                <Check className="h-3 w-3" aria-hidden />
                Done
              </span>
            )}
          </h2>
          {subtitle && <p className="mt-1 text-body-sm text-muted">{subtitle}</p>}
        </div>
      </header>
      <div className="p-5">{children}</div>
    </section>
  );
}

/** Single-select chip group used for demographics and wealth backgrounds. */
export function ChipGroup<T extends string>({
  label,
  value,
  options,
  onChange,
  required,
  hint,
}: {
  label: string;
  /** Current selection. Plain `string` so callers can pass raw form state. */
  value: string;
  options: { value: T; label: string; note?: string }[];
  onChange: (value: T) => void;
  required?: boolean;
  hint?: ReactNode;
}) {
  return (
    <fieldset className="rounded-xl border border-card-border/70 bg-card-muted/40 p-3.5">
      <legend className="contents">
        <FieldCaption required={required} hint={hint}>
          {label}
        </FieldCaption>
      </legend>
      <div className="flex flex-wrap gap-2">
        {options.map((opt) => {
          const selected = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange(opt.value)}
              aria-pressed={selected}
              className={`rounded-xl border px-3.5 py-2.5 text-left text-body-sm transition-all ${
                selected
                  ? "border-primary bg-primary/15 font-semibold text-foreground ring-1 ring-primary/30"
                  : "border-card-border bg-card text-muted hover:border-primary/40 hover:bg-card-elevated hover:text-foreground"
              }`}
            >
              <span className="block leading-tight">{opt.label}</span>
              {opt.note && (
                <span
                  className={`mt-1 block font-mono text-body-sm leading-tight ${
                    selected ? "text-foreground/80" : "text-muted/80"
                  }`}
                >
                  {opt.note}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
