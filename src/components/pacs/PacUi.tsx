"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { Tooltip } from "@/components/ui/Tooltip";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { entityHref } from "@/lib/pacs/labels";

export const PAC_INPUT_CLASS =
  "h-8 w-full rounded-md border border-card-border bg-background px-2.5 text-body-sm text-foreground placeholder:text-muted/70 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50";

export const PAC_SELECT_CLASS =
  "h-8 w-full rounded-md border border-card-border bg-background px-2.5 text-body-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50";

export const PAC_BTN_PRIMARY =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-md bg-primary px-3 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-45";

export const PAC_BTN_SECONDARY =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-md border border-card-border bg-background px-3 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-45";

export const PAC_BTN_DANGER =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-md bg-error px-3 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-error/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error disabled:cursor-not-allowed disabled:opacity-45";

export function PacSectionHeader({
  title,
  meta,
  help,
  actions,
}: {
  title: string;
  meta?: ReactNode;
  help?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border pb-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <h2 className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
          {title}
        </h2>
        {help && <Tooltip content={help} label={`About ${title.toLowerCase()}`} />}
        {meta != null && <span className="text-body-sm tabular-nums text-muted">{meta}</span>}
      </div>
      {actions != null && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
    </div>
  );
}

export function PacKVRow({
  label,
  value,
  hint,
  mono = true,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-card-border/50 py-1.5 text-body-sm last:border-b-0">
      <dt className="text-muted">{label}</dt>
      <dd className="flex items-baseline justify-end gap-2 text-right">
        {hint != null && <span className="text-body-sm tabular-nums text-muted">{hint}</span>}
        <span
          className={`whitespace-nowrap font-medium tabular-nums text-foreground ${mono ? "font-mono" : ""}`}
        >
          {value}
        </span>
      </dd>
    </div>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

export function PacSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`${PILL_TRACK} flex-wrap border border-card-border`}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => onChange(option.value)}
            className={`inline-flex h-7 items-center gap-1.5 px-2.5 text-body-sm ${pillClass(selected)}`}
          >
            <span>{option.label}</span>
            {option.count != null && (
              <span className={`font-mono tabular-nums ${selected ? "opacity-85" : "text-muted"}`}>
                ({option.count})
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function PacUnderlineTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
  flush = true,
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
  flush?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`flex items-center gap-1 overflow-x-auto ${flush ? "border-b border-card-border" : ""} ${className}`}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option.value)}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              selected
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:border-card-border hover:text-foreground"
            }`}
          >
            <span>{option.label}</span>
            {option.count != null && (
              <span
                className={`font-mono text-body-sm tabular-nums ${
                  selected ? "text-primary" : "text-muted"
                }`}
              >
                ({option.count})
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function PacEntityLink({
  kind,
  id,
  name,
  avatarUrl,
  borderKey,
  tintColor,
  showAvatar = false,
  className = "font-medium text-primary hover:underline",
}: {
  kind: string | null | undefined;
  id: string | null | undefined;
  name: string;
  avatarUrl?: string | null;
  borderKey?: string | null;
  tintColor?: string | null;
  showAvatar?: boolean;
  className?: string;
}) {
  const href = entityHref(kind, id);
  const isPerson = kind === "character" || kind === "npp";
  const content = (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {showAvatar && isPerson && (
        <Avatar
          url={avatarUrl}
          name={name}
          size="h-5 w-5"
          initialClassName="text-body-sm"
          borderKey={borderKey}
          tintColor={tintColor}
        />
      )}
      <span className="truncate">{name}</span>
      {kind === "npp" && showAvatar && (
        <span className="shrink-0 rounded bg-card-elevated px-1 py-0.5 text-body-sm font-medium uppercase leading-none text-muted">
          NPP
        </span>
      )}
    </span>
  );
  if (!href)
    return (
      <span className="inline-flex min-w-0 items-center font-medium text-foreground">
        {content}
      </span>
    );
  return (
    <Link href={href} className={`inline-flex min-w-0 items-center ${className}`}>
      {content}
    </Link>
  );
}
