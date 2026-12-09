"use client";
import type { ReactNode } from "react";

export type RestructureFn = (
  command: Record<string, unknown>,
  targetId?: string
) => Promise<{ ok: true; payload: unknown } | { ok: false; error: string }>;

export const BTN_PRIMARY =
  "inline-flex h-7 items-center justify-center gap-1.5 rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-45";
export const BTN_DANGER =
  "inline-flex h-7 items-center justify-center gap-1.5 rounded-[calc(var(--corp-rad,6px)-2px)] border border-error bg-error px-2.5 text-body-sm font-medium text-background hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45";
export const BTN_SECONDARY =
  "inline-flex h-7 items-center justify-center gap-1.5 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2.5 text-body-sm font-medium text-foreground hover:bg-card-elevated disabled:cursor-not-allowed disabled:opacity-45";
export const BTN_QUIET =
  "inline-flex h-7 items-center justify-center rounded-[calc(var(--corp-rad,6px)-2px)] px-2 text-body-sm text-muted hover:bg-card-elevated hover:text-foreground";
export const INPUT =
  "h-8 w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none";

export function ModalShell({
  title,
  maxWidth = "max-w-xl",
  onClose,
  children,
}: {
  title: string;
  maxWidth?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${maxWidth} max-h-[92vh] overflow-y-auto rounded-[var(--corp-rad,6px)] border border-card-border bg-background p-5 shadow-2xl space-y-4`}
      >
        <div className="flex items-center justify-between border-b border-card-border pb-2.5">
          <div className="flex items-center gap-2">
            <span aria-hidden className="h-3 w-[3px] rounded-full bg-primary/80" />
            <h2 className="text-body font-semibold text-foreground">{title}</h2>
          </div>
          <button type="button" onClick={onClose} className={BTN_QUIET}>
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
