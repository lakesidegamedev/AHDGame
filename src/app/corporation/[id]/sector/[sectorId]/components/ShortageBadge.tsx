"use client";

interface ShortageBadgeProps {
  ratio: number;
}

export default function ShortageBadge({ ratio }: ShortageBadgeProps) {
  // Severity tiers based on raw demand/supply ratio.
  let label: string;
  let colorClass: string;
  if (ratio >= 3) {
    label = "Critical";
    colorClass = "border-card-border bg-card-muted/60 text-error";
  } else if (ratio >= 2) {
    label = "Severe";
    colorClass = "border-card-border bg-card-muted/60 text-warning";
  } else if (ratio >= 1.5) {
    label = "Moderate";
    colorClass = "border-card-border bg-card-muted/60 text-warning";
  } else {
    label = "Mild";
    colorClass = "border-card-border bg-card-muted/60 text-muted";
  }

  return (
    <span
      className={`ml-1.5 inline-flex items-center rounded border px-1.5 py-0 text-body-sm font-medium ${colorClass}`}
      title={`Global shortage: worldwide demand is ${ratio.toFixed(1)}x worldwide supply. This is the WORLD market, not this state. Your state can be well supplied while this still reads Severe. Margin effects soften above 3x.`}
    >
      {label}
    </span>
  );
}
