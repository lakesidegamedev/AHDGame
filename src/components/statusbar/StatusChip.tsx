// Shared shell for StatusBar chips - InfoTooltip + colored button trigger.
// Caller passes color classes (so each chip's exact bg/text/hover combo is
// preserved verbatim), an optional icon, the value text/element to display,
// an aria-label, and the tooltip body as children or lazy renderTooltip.

import type { ReactNode } from "react";
import { InfoTooltip } from "@/components/InfoTooltip";

const BUTTON_BASE =
  "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-body-sm font-bold tabular-nums transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:gap-1.5 sm:px-2 sm:py-1 sm:text-body-sm";

interface StatusChipProps {
  /** Tailwind color classes for the button: bg, text, hover:bg. */
  colorClasses: string;
  /** Optional icon - typically <svg>. Caller controls breakpoint visibility
   * via icon className (e.g. `hidden sm:block`). */
  icon?: ReactNode;
  /** Trigger value text or element shown after the icon. */
  value: ReactNode;
  /** aria-label for the button trigger. */
  ariaLabel: string;
  /** Tooltip popover width. Default 220. */
  width?: number;
  /** Extra classes appended to the InfoTooltip wrapper (e.g.
   * `"hidden sm:inline-flex"` for desktop-only chips). */
  wrapperClassName?: string;
  /** Tooltip body content. */
  children?: ReactNode;
  /** Lazy tooltip builder invoked only while the tooltip is open. */
  renderTooltip?: () => ReactNode;
}

export function StatusChip({
  colorClasses,
  icon,
  value,
  ariaLabel,
  width = 220,
  wrapperClassName,
  children,
  renderTooltip,
}: StatusChipProps) {
  return (
    <InfoTooltip
      className={`cursor-pointer ${wrapperClassName ?? ""}`.trim()}
      width={width}
      renderTooltip={renderTooltip}
      trigger={
        <button type="button" className={`${BUTTON_BASE} ${colorClasses}`} aria-label={ariaLabel}>
          {icon}
          {value}
        </button>
      }
    >
      {children}
    </InfoTooltip>
  );
}
