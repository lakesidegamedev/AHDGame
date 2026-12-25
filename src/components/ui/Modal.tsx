"use client";

import {
  useEffect,
  useId,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { useBodyScrollLock } from "./useBodyScrollLock";

interface ModalProps {
  open: boolean;
  /**
   * Either a plain string (rendered as `<h2>`) or a ReactNode for custom
   * header layouts (icon + title + subtitle, multi-line headers, etc.).
   */
  title?: ReactNode;
  /** Accessible name for a header without text. */
  ariaLabel?: string;
  children: ReactNode;
  onClose: () => void;
  /** Tailwind max-width class for the dialog. Defaults to `max-w-md`. */
  maxWidthClass?: string;
  /**
   * Whether pressing Escape calls `onClose`. Default `true`.
   * Set to `false` for dialogs that must be dismissed deliberately
   * (e.g. multi-step flows partway through irreversible actions).
   */
  closeOnEscape?: boolean;
  /**
   * Switch the outer container from centered to top-aligned with
   * `overflow-y-auto py-8`, so long-form content (e.g. propose-bill
   * forms) scrolls without clipping. Default `false`.
   */
  scrollable?: boolean;
  /**
   * Right-aligned slot in the header row, rendered between the title
   * and the close-X. Useful for admin/status badges, GitHub links, etc.
   */
  headerActions?: ReactNode;
  /**
   * Class names applied to the body wrapper around `children`. Defaults
   * to `px-5 pb-5` (matches the inherited inner-padding layout). Pass
   * `"p-0"` (or any custom string) to opt out for dialogs that
   * want edge-to-edge bordered sections inside the body.
   */
  bodyClassName?: string;
  /** A restrained, internally scrolling panel for desktop settings forms. */
  variant?: "default" | "panel";
}

type DialogEntry = { dialog: HTMLDivElement; opener: HTMLElement | null };
const openDialogs: DialogEntry[] = [];
const focusableSelector =
  'button, a[href], input:not([type="hidden"]), select, textarea, summary, iframe, [contenteditable="true"], [tabindex]';

function isVisible(element: HTMLElement) {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  return (
    element.checkVisibility?.({ checkVisibilityCSS: true }) ??
    (element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible")
  );
}

function getTabStops(dialog: HTMLElement) {
  const stops = Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(":disabled") &&
      element.closest('[role="dialog"]') === dialog &&
      isVisible(element)
  );
  const checkedRadios = stops.filter((element): element is HTMLInputElement =>
    element.matches('input[type="radio"]:checked')
  );
  return stops
    .filter(
      (element) =>
        !(element instanceof HTMLInputElement && element.type === "radio" && element.name) ||
        !checkedRadios.some(
          (radio) => radio !== element && radio.form === element.form && radio.name === element.name
        )
    )
    .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
}

function focusDialog(dialog: HTMLElement) {
  (getTabStops(dialog)[0] ?? dialog).focus({ preventScroll: true });
}

function restorePageFocus(doc: Document) {
  const fallback = doc.querySelector<HTMLElement>("main") ?? doc.body;
  const needsTabIndex = !fallback.hasAttribute("tabindex");
  if (needsTabIndex) fallback.tabIndex = -1;
  fallback.focus({ preventScroll: true });
  if (needsTabIndex) fallback.removeAttribute("tabindex");
}

/**
 * Lightweight overlay dialog. Used for savings deposit/withdraw,
 * propose-bill forms, settings panels, and similar focused flows.
 */
export function Modal({
  open,
  title,
  ariaLabel,
  children,
  onClose,
  maxWidthClass = "max-w-md",
  closeOnEscape = true,
  scrollable = false,
  headerActions,
  bodyClassName,
  variant = "default",
}: ModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  useBodyScrollLock(open);

  useInsertionEffect(() => {
    if (!open) return;
    // Capture focus before a child with autoFocus can move it.
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }, [open]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const doc = dialog.ownerDocument;
    const entry = { dialog, opener: openerRef.current };
    const nestedIndex = openDialogs.findIndex((other) => dialog.contains(other.dialog));
    openDialogs.splice(nestedIndex === -1 ? openDialogs.length : nestedIndex, 0, entry);
    if (openDialogs.at(-1) === entry && !dialog.contains(doc.activeElement)) {
      focusDialog(dialog);
    }

    return () => {
      const wasTop = openDialogs.at(-1) === entry;
      openDialogs.splice(openDialogs.indexOf(entry), 1);
      for (const other of openDialogs) {
        if (dialog.contains(other.opener)) other.opener = entry.opener;
      }
      if (!wasTop) return;
      const next = openDialogs.at(-1)?.dialog;
      const opener = entry.opener;
      if (
        opener?.isConnected &&
        !dialog.contains(opener) &&
        (!next || next.contains(opener)) &&
        isVisible(opener)
      ) {
        opener.focus({ preventScroll: true });
        if (doc.activeElement === opener) return;
      }
      if (next) focusDialog(next);
      else restorePageFocus(doc);
    };
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || openDialogs.at(-1)?.dialog !== dialog) return;
      if (event.key === "Escape" && closeOnEscape) {
        event.preventDefault();
        onClose();
      }
      if (event.key !== "Tab") return;
      const stops = getTabStops(dialog);
      const active = dialog.ownerDocument.activeElement;
      const current = stops.findIndex((stop) => stop === active);
      if (current === -1 || current === (event.shiftKey ? 0 : stops.length - 1)) {
        event.preventDefault();
        (stops.at(event.shiftKey ? -1 : 0) ?? dialog).focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, closeOnEscape, onClose]);

  if (!open) return null;

  // Vertical padding clears the notch and home indicator when the page runs
  // edge to edge (viewport-fit=cover); env() resolves to 0 everywhere else.
  const layoutClass =
    scrollable && variant !== "panel"
      ? "items-start overflow-y-auto pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom),var(--native-dock-height,0px))]"
      : "items-center pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom),var(--native-dock-height,0px))]";

  const renderedBodyClass = bodyClassName ?? "px-5 pb-5";

  return (
    <div
      ref={dialogRef}
      className={`fixed inset-0 z-[100] flex overscroll-contain ${layoutClass} justify-center px-4`}
      role="dialog"
      aria-modal
      tabIndex={-1}
      aria-labelledby={!ariaLabel && title ? titleId : undefined}
      aria-label={ariaLabel}
    >
      <button
        type="button"
        className="absolute inset-0 backdrop-blur-[1px]"
        style={{ background: "var(--modal-backdrop)" }}
        onClick={onClose}
        aria-label="Close dialog"
        tabIndex={-1}
      />
      <div
        className={`relative z-10 w-full ${maxWidthClass} border border-card-border shadow-2xl ${variant === "panel" ? "flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-sm bg-background" : "rounded-xl bg-card"}`}
      >
        <div
          className={`flex shrink-0 items-start justify-between gap-3 px-5 pt-5 pb-4 ${variant === "panel" ? "border-b border-card-border" : ""}`}
        >
          {typeof title === "string" ? (
            <h2 id={titleId} className="flex-1 min-w-0 text-heading font-semibold text-foreground">
              {title}
            </h2>
          ) : (
            <div id={titleId} className="flex-1 min-w-0">
              {title}
            </div>
          )}
          {headerActions !== undefined && <div className="shrink-0">{headerActions}</div>}
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1 text-muted hover:bg-card-elevated hover:text-foreground"
            aria-label="Close"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>
        <div
          className={
            variant === "panel" ? `${renderedBodyClass} min-h-0 overflow-y-auto` : renderedBodyClass
          }
        >
          {children}
        </div>
      </div>
    </div>
  );
}
