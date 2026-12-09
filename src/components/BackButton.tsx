"use client";

import { useRouter } from "next/navigation";
import { useHydrated } from "@/hooks/useHydrated";

interface BackButtonProps {
  /** Shown when no referrer detected (direct navigation). Hidden if null. */
  fallbackLabel?: string | null;
  /** Fallback URL when using fallbackLabel */
  fallbackHref?: string;
  /** Show only the icon, hide the label text */
  iconOnly?: boolean;
}

const ROUTE_LABELS: { pattern: RegExp; label: string }[] = [
  { pattern: /\/map/, label: "Back to map" },
  { pattern: /\/elections/, label: "Back to elections" },
  { pattern: /\/state\//, label: "Back to state" },
  { pattern: /\/congress/, label: "Back to Congress" },
  { pattern: /\/country\/uk/, label: "Back to United Kingdom" },
  { pattern: /\/uk(\/|$)/, label: "Back to United Kingdom" },
  { pattern: /\/world/, label: "Back to world" },
];

export default function BackButton({
  fallbackLabel = null,
  fallbackHref,
  iconOnly = false,
}: BackButtonProps) {
  const router = useRouter();
  const hydrated = useHydrated();
  if (!hydrated) return null;

  const referrer = document.referrer ? new URL(document.referrer) : null;
  const sameOrigin = referrer?.origin === window.location.origin;
  const label =
    sameOrigin && referrer
      ? (ROUTE_LABELS.find(({ pattern }) => pattern.test(referrer.pathname))?.label ?? "Back")
      : fallbackLabel;
  if (!label) return null;

  const handleClick = () => {
    if (sameOrigin) {
      router.back();
    } else if (fallbackHref) {
      router.push(fallbackHref);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={iconOnly ? label || "Back" : undefined}
      className={`transition-colors inline-flex items-center rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${iconOnly ? "relative text-white hover:text-white/80 after:absolute after:left-1/2 after:top-1/2 after:h-10 after:w-10 after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']" : "text-body text-muted hover:text-foreground gap-1.5"}`}
      title={label || undefined}
    >
      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
      </svg>
      {!iconOnly && label}
    </button>
  );
}
