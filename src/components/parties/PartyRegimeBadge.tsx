import type { PoliticalParty } from "@/lib/db/types/party";

type RegimeStatus = PoliticalParty["regimeStatus"];

interface PartyRegimeBadgeProps {
  regimeStatus: RegimeStatus | undefined;
  className?: string;
}

const STYLES: Record<
  Exclude<RegimeStatus, null | undefined>,
  { label: string; classes: string }
> = {
  ruling: {
    label: "Ruling",
    classes: "bg-success/15 text-success border border-success/40",
  },
  approved: {
    label: "Approved",
    classes: "bg-warning/15 text-warning border border-warning/40",
  },
  banned: {
    label: "Banned",
    classes: "bg-error/15 text-error border border-error/40",
  },
};

/**
 * Render a small inline chip that surfaces a party's regime status
 * (Ruling / Approved / Banned) in a one-party-state country.
 * Renders nothing when `regimeStatus` is null or undefined — i.e. the
 * party belongs to a non-one-party country.
 */
export function PartyRegimeBadge({ regimeStatus, className }: PartyRegimeBadgeProps) {
  if (!regimeStatus) return null;
  const style = STYLES[regimeStatus];
  return (
    <span
      className={[
        "inline-flex items-center rounded-full px-2 py-0.5 text-body-sm font-medium",
        style.classes,
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={`Regime status: ${style.label}`}
    >
      {style.label}
    </span>
  );
}
