"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";

export interface AndyMenuItem {
  label: string;
  onSelect?: () => void;
  /** A link item, opened in this tab. */
  href?: string;
  /** Shows a tick; the item is then a toggle. */
  checked?: boolean;
  disabled?: boolean;
}

/** A small popover list: the header's Andy menu, the composer's plus and an answer's More. */
export function AndyMenu({
  label,
  trigger,
  items,
  triggerClassName,
  align = "left",
  opens = "down",
}: {
  label: string;
  trigger: ReactNode;
  items: AndyMenuItem[];
  triggerClassName: string;
  align?: "left" | "right";
  opens?: "up" | "down";
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const itemClass =
    "flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 text-left text-body text-foreground hover:bg-card-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 sm:min-h-[34px] sm:text-body-sm";

  return (
    <span
      ref={rootRef}
      className="relative inline-flex"
      onKeyDown={(e) => {
        // Escape shuts the menu only; the drawer listens for it on the window.
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        e.nativeEvent.stopImmediatePropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        className={triggerClassName}
      >
        {trigger}
      </button>
      {open && (
        <span
          role="menu"
          aria-label={label}
          className={`absolute z-20 block w-60 rounded-xl border border-card-border bg-card p-1 shadow-modal ${align === "right" ? "right-0" : "left-0"} ${opens === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"}`}
        >
          {items.map((item) =>
            item.href ? (
              <a key={item.label} role="menuitem" href={item.href} className={itemClass}>
                {item.label}
              </a>
            ) : (
              <button
                key={item.label}
                type="button"
                role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={item.checked}
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  item.onSelect?.();
                }}
                className={itemClass}
              >
                <span className="flex-1">{item.label}</span>
                {item.checked && <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />}
              </button>
            )
          )}
        </span>
      )}
    </span>
  );
}
