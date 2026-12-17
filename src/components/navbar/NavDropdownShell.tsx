"use client";

import { useState, useRef, useCallback, type ReactNode } from "react";
import { useClickOutside } from "@/hooks/useClickOutside";
import { AnchoredDropdownPanel } from "@/components/navbar/AnchoredDropdownPanel";

interface NavDropdownShellProps {
  label: ReactNode;
  /** Tailwind width class for the open panel, e.g. `w-52`. */
  panelWidthClass: string;
  onPreload: () => void;
  renderPanel: (close: () => void) => ReactNode;
  panelRole?: "menu";
}

/** Desktop navbar trigger button plus its click-outside dropdown panel. */
export function NavDropdownShell({
  label,
  panelWidthClass,
  onPreload,
  renderPanel,
  panelRole,
}: NavDropdownShellProps) {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const closeDropdown = useCallback(() => setIsOpen(false), []);
  // The panel is portaled to body, so its clicks must be named explicitly or
  // every interaction inside it would read as a click-outside.
  useClickOutside(dropdownRef, isOpen, closeDropdown, {
    closeOnEscape: true,
    alsoInside: panelRef,
  });

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        ref={triggerRef}
        onClick={() => setIsOpen(!isOpen)}
        onPointerEnter={onPreload}
        onFocus={onPreload}
        className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-body font-medium text-muted transition-colors hover:bg-card hover:text-foreground"
        aria-expanded={isOpen}
        aria-haspopup="menu"
      >
        {label}
        <svg
          className={`h-4 w-4 transition-transform ${isOpen ? "rotate-180" : ""}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {isOpen && (
        <AnchoredDropdownPanel
          anchorRef={triggerRef}
          panelRef={panelRef}
          align="right"
          width={panelWidthClass}
          padded={false}
        >
          <div role={panelRole}>{renderPanel(closeDropdown)}</div>
        </AnchoredDropdownPanel>
      )}
    </div>
  );
}
