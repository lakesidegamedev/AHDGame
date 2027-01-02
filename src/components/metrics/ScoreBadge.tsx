import { scoreColor } from "./scoreColor";

interface ScoreBadgeProps {
  /** Score from 0 to 100. */
  score: number;
  /** Tier label (e.g. from `getMetricBadge(score).label`). */
  label?: string;
  className?: string;
}

/** Compact score chip colored with theme semantic tokens via {@link scoreColor}. */
export function ScoreBadge({ score, label, className = "" }: ScoreBadgeProps) {
  const color = scoreColor(score);
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-body-sm font-semibold ${className}`}
      style={{
        borderColor: `color-mix(in srgb, ${color} 40%, transparent)`,
        background: `color-mix(in srgb, ${color} 12%, transparent)`,
        color,
      }}
    >
      <span className="font-mono tabular-nums">{Math.round(score)}</span>
      {label && <span className="opacity-85">{label}</span>}
    </span>
  );
}

export default ScoreBadge;
