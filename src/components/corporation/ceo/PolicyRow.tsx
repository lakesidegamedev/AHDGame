"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { SmallButton } from "../dense/DenseKit";

/**
 * One set-and-forget policy as a compact ledger row: label, current setting,
 * optional attention badge, and a button that expands its controls inline.
 * Keeps background tuning knobs visually quieter than daily levers and major
 * corporate actions.
 */
export function PolicyRow({
  id,
  label,
  summary,
  badge,
  actionLabel = "Edit",
  defaultOpen = false,
  children,
}: {
  id?: string;
  label: string;
  summary: ReactNode;
  badge?: ReactNode;
  actionLabel?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(
    () =>
      defaultOpen ||
      (Boolean(id) && typeof window !== "undefined" && window.location.hash === `#${id}`)
  );
  const panelId = useId();

  useEffect(() => {
    if (!id || typeof window === "undefined") return;
    const onHashChange = () => {
      if (window.location.hash === `#${id}`) {
        setOpen(true);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [id]);

  return (
    <div id={id} className="scroll-mt-24 border-b border-card-border/60 last:border-b-0">
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 py-1.5 sm:flex-nowrap">
        <div className="flex w-full shrink-0 items-center gap-2 text-body-sm font-medium text-foreground sm:w-48">
          <span>{label}</span>
          {badge}
        </div>
        <div className="min-w-0 flex-1 text-body-sm text-muted">{summary}</div>
        <SmallButton
          aria-expanded={open}
          aria-controls={panelId}
          ariaLabel={`${open ? "Close" : actionLabel}: ${label}`}
          onClick={() => setOpen((prev) => !prev)}
        >
          {open ? "Close" : actionLabel}
        </SmallButton>
      </div>
      {open && (
        <div id={panelId} className="mb-3 ml-1 border-l-2 border-card-border pl-4 pt-2 pb-1">
          {children}
        </div>
      )}
    </div>
  );
}
