"use client";

import { cloneElement, isValidElement, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface InfoTooltipProps {
  /** The element that triggers the tooltip (info icon, badge, card, etc.) */
  trigger: React.ReactNode;
  /** Tooltip content */
  children?: React.ReactNode;
  /** Lazy tooltip builder invoked only while the tooltip is open. */
  renderTooltip?: () => React.ReactNode;
  /** Preferred width in pixels (default 256) */
  width?: number;
  /** Extra class on the trigger wrapper */
  className?: string;
}

interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
}

/**
 * Mobile-friendly tooltip using a portal.
 * - Desktop: shows on hover or keyboard focus
 * - Mobile: tap to open, tap trigger or outside to close
 */
export function InfoTooltip({
  trigger,
  children,
  renderTooltip,
  width = 256,
  className,
}: InfoTooltipProps) {
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchWasOpen = useRef<boolean | null>(null);
  const tooltipId = useId();
  const descriptionId = anchor ? tooltipId : undefined;
  const focusableTrigger =
    isValidElement<{
      "aria-describedby"?: string;
      disabled?: boolean;
      href?: string;
      tabIndex?: number;
    }>(trigger) &&
    typeof trigger.type === "string" &&
    !trigger.props.disabled &&
    (trigger.props.tabIndex ?? 0) >= 0 &&
    (trigger.type === "button" ||
      (trigger.type === "a" && Boolean(trigger.props.href)) ||
      trigger.props.tabIndex !== undefined);

  function getRect(): AnchorRect | null {
    if (!triggerRef.current) return null;
    const r = triggerRef.current.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width };
  }

  function open() {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    const r = getRect();
    if (r) setAnchor(r);
  }

  function close(delay = 120) {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    if (delay === 0) setAnchor(null);
    else leaveTimer.current = setTimeout(() => setAnchor(null), delay);
  }

  function handleMouseEnter() {
    open();
  }

  function handleMouseLeave() {
    if (
      triggerRef.current?.contains(document.activeElement) &&
      document.activeElement?.matches(":focus-visible")
    )
      return;
    close();
  }

  function handleClick(e: React.MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    const wasOpen = e.detail > 0 ? (touchWasOpen.current ?? Boolean(anchor)) : Boolean(anchor);
    touchWasOpen.current = null;
    if (wasOpen) {
      close(0);
    } else {
      open();
    }
  }

  function handleTouchStart(e: React.TouchEvent) {
    // Prevent double-tap zoom on mobile
    e.stopPropagation();
  }

  useEffect(
    () => () => {
      if (leaveTimer.current) clearTimeout(leaveTimer.current);
    },
    []
  );

  useEffect(() => {
    if (!anchor) return;
    function onOutside(e: MouseEvent | TouchEvent) {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (tooltipRef.current?.contains(target)) return;
      setAnchor(null);
    }
    function onEscape(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented) close(0);
    }
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("touchstart", onOutside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("touchstart", onOutside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [anchor]);

  // Compute position: prefer below, flip above if not enough room
  const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;
  const viewportW = typeof window !== "undefined" ? window.innerWidth : 1200;
  let top: number | undefined;
  let bottom: number | undefined;
  let left: number | undefined;
  let arrowOnBottom = false;
  let arrowLeftPx: number | undefined;
  // Room left in the viewport on the chosen side. Long explainers scroll inside
  // the tooltip instead of running off-screen and reading as truncated.
  let maxBodyHeight: number | undefined;

  if (anchor) {
    const spaceBelow = viewportH - anchor.bottom;
    const spaceAbove = anchor.top;
    if (spaceBelow >= 200 || spaceBelow >= spaceAbove) {
      top = anchor.bottom + 8;
      arrowOnBottom = false;
      maxBodyHeight = Math.max(120, viewportH - top - 8 - 24);
    } else {
      bottom = viewportH - anchor.top + 8;
      arrowOnBottom = true;
      maxBodyHeight = Math.max(120, anchor.top - 8 - 8 - 24);
    }
    // Center under/over trigger, clamp to viewport
    const idealLeft = anchor.left + anchor.width / 2 - width / 2;
    left = Math.max(8, Math.min(idealLeft, viewportW - width - 8));
    // Arrow points at trigger center, clamped within tooltip bounds
    const triggerCenter = anchor.left + anchor.width / 2;
    arrowLeftPx = Math.max(12, Math.min(triggerCenter - left, width - 12));
  }

  const arrowStyle = { left: arrowLeftPx, transform: "translateX(-50%)" };

  const tooltip = anchor && (
    <div
      id={tooltipId}
      role="tooltip"
      ref={tooltipRef}
      style={{ position: "fixed", top, bottom, left, width, zIndex: 9999 }}
      className="rounded-xl border border-card-border bg-card shadow-modal p-3 text-body-sm pointer-events-auto"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {/* Arrow */}
      {!arrowOnBottom && (
        <>
          <div
            className="absolute border-[5px] border-transparent border-b-card-border"
            style={{ bottom: "100%", ...arrowStyle }}
          />
          <div
            className="absolute border-[5px] border-transparent border-b-card"
            style={{ bottom: "calc(100% - 1px)", ...arrowStyle }}
          />
        </>
      )}
      {arrowOnBottom && (
        <>
          <div
            className="absolute border-[5px] border-transparent border-t-card-border"
            style={{ top: "100%", ...arrowStyle }}
          />
          <div
            className="absolute border-[5px] border-transparent border-t-card"
            style={{ top: "calc(100% - 1px)", ...arrowStyle }}
          />
        </>
      )}
      <div style={{ maxHeight: maxBodyHeight }} className="overflow-y-auto">
        {anchor ? (renderTooltip ? renderTooltip() : children) : null}
      </div>
    </div>
  );

  return (
    <>
      <span
        ref={triggerRef}
        tabIndex={focusableTrigger ? undefined : 0}
        aria-describedby={focusableTrigger ? undefined : descriptionId}
        className={`relative inline-block cursor-help touch-manipulation min-h-[24px] min-w-[24px] ${className ?? ""}`}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onFocus={open}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) close(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && anchor) {
            e.stopPropagation();
            close(0);
          }
        }}
        onClick={handleClick}
        onPointerDown={(e) => {
          touchWasOpen.current = e.pointerType === "touch" ? Boolean(anchor) : null;
        }}
        onTouchStart={handleTouchStart}
      >
        {focusableTrigger
          ? cloneElement(trigger, {
              "aria-describedby":
                [trigger.props["aria-describedby"], descriptionId].filter(Boolean).join(" ") ||
                undefined,
            })
          : trigger}
      </span>
      {tooltip && createPortal(tooltip, document.body)}
    </>
  );
}
