"use client";

import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

export type ToastVariant = "success" | "error" | "info" | "warning";

interface ToastProps {
  message: string;
  variant?: ToastVariant;
  duration?: number;
  onClose: () => void;
}

const variantStyles: Record<
  ToastVariant,
  { border: string; accent: string; iconColor: string; icon: ReactNode }
> = {
  success: {
    border: "border-success/40",
    accent: "border-l-success",
    iconColor: "text-success",
    icon: (
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
    ),
  },
  error: {
    border: "border-error/40",
    accent: "border-l-error",
    iconColor: "text-error",
    icon: (
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
      />
    ),
  },
  info: {
    border: "border-info/40",
    accent: "border-l-info",
    iconColor: "text-info",
    icon: (
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
      />
    ),
  },
  warning: {
    border: "border-warning/40",
    accent: "border-l-warning",
    iconColor: "text-warning",
    icon: (
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M12 9v2m0 4h.01M12 3l9 16H3L12 3z"
      />
    ),
  },
};

/**
 * Non-blocking toast notification. Auto-dismisses after duration.
 * Supports success, error, info, and warning variants.
 */
export function Toast({ message, variant = "success", duration = 4000, onClose }: ToastProps) {
  const [exiting, setExiting] = useState(false);
  const close = useEffectEvent(() => onClose());
  const style = variantStyles[variant];

  useEffect(() => {
    if (exiting) {
      const timer = setTimeout(() => close(), 220);
      return () => clearTimeout(timer);
    }
    const timer = setTimeout(() => setExiting(true), duration);
    return () => clearTimeout(timer);
  }, [duration, exiting]);

  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      aria-live={variant === "error" ? "assertive" : "polite"}
      style={{
        animation: exiting ? "toastOut 0.22s ease forwards" : "toastIn 0.25s ease forwards",
      }}
      className={`pointer-events-none fixed left-1/2 top-[calc(var(--navbar-height,3.5rem)+0.75rem+env(safe-area-inset-top))] bottom-auto z-[210] flex w-auto max-w-[min(calc(100vw-2rem),26rem)] -translate-x-1/2 items-start gap-3 rounded-lg border border-l-4 bg-card/95 px-4 py-3 text-body font-medium text-foreground shadow-xl backdrop-blur-md sm:top-auto sm:bottom-[max(calc(5rem+env(safe-area-inset-bottom)),calc(var(--status-bar-height,0px)+1rem))] ${style.border} ${style.accent}`}
    >
      <svg
        className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconColor}`}
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        aria-hidden="true"
      >
        {style.icon}
      </svg>
      <span className="min-w-0 flex-1 break-words">{message}</span>
      <button
        type="button"
        onClick={() => setExiting(true)}
        aria-label="Dismiss notification"
        className="pointer-events-auto -mr-1 mt-0.5 shrink-0 opacity-60 transition-opacity hover:opacity-100"
      >
        <svg
          className="h-4 w-4"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M6 18L18 6M6 6l12 12"
          />
        </svg>
      </button>
    </div>
  );
}
