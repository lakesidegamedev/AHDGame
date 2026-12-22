import type { CrossPressureForces } from "@/lib/db/types/nppVotePrediction";
import {
  describeForcePull,
  formatForceValue,
  roundForce,
  sumRoundedForces,
} from "@/lib/npp/crossPressureDisplay";
import { toneText, type Tone } from "@/lib/ui/tone";

/**
 * Stacked horizontal bar visualising the cross-pressure forces (ideology,
 * party whip, home constituency, donor base, interest groups) on a shared
 * -100..+100 axis. Positive forces push Aye (right), negatives push Nay (left).
 */

interface ForceBarProps {
  forces: CrossPressureForces;
  /** Hide the per-force legend row. Use in compact list rows where space is at a premium. */
  hideLegend?: boolean;
}

type ForceKey = "ideology" | "whip" | "district" | "donors" | "lobbying";

// Semantic CSS custom properties keep the stacked bar legible across all 12 themes.
const FORCE_LABELS: Array<{
  key: ForceKey;
  label: string;
  color: string;
}> = [
  { key: "ideology", label: "Personal ideology", color: "var(--primary)" },
  { key: "whip", label: "Party whip", color: "var(--info)" },
  { key: "district", label: "Home constituency", color: "var(--secondary)" },
  { key: "donors", label: "Donor base", color: "var(--gold)" },
  { key: "lobbying", label: "Interest groups", color: "var(--warning)" },
];

function directionTone(direction: "aye" | "nay" | "neutral"): Tone {
  if (direction === "aye") return "gain";
  if (direction === "nay") return "loss";
  return "neutral";
}

export function CrossPressureForceBar({ forces, hideLegend = false }: ForceBarProps) {
  const safe: Record<ForceKey, number> = {
    ideology: roundForce(forces.ideology),
    whip: roundForce(forces.whip),
    district: roundForce(forces.district),
    donors: roundForce(forces.donors),
    lobbying: roundForce(forces.lobbying ?? 0),
  };
  const sum = sumRoundedForces(safe);
  const positives = FORCE_LABELS.map(({ key, color }) => ({
    key,
    color,
    value: safe[key],
  })).filter((f) => f.value > 0);
  const negatives = FORCE_LABELS.map(({ key, color }) => ({
    key,
    color,
    value: safe[key],
  })).filter((f) => f.value < 0);
  const totalPositive = positives.reduce((s, f) => s + f.value, 0);
  const totalNegative = Math.abs(negatives.reduce((s, f) => s + f.value, 0));
  const maxScale = Math.max(totalPositive, totalNegative, 100);
  const verdictTone = sum > 5 ? "var(--success)" : sum < -5 ? "var(--error)" : "var(--muted)";
  const netDirection = sum > 5 ? "toward Aye" : sum < -5 ? "toward Nay" : "near tie";
  const netTone: Tone = sum > 5 ? "gain" : sum < -5 ? "loss" : "neutral";

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-body-sm text-muted">
        <span>Pulls Nay</span>
        <span>Balanced</span>
        <span>Pulls Aye</span>
      </div>
      <div className="relative flex h-6 w-full items-stretch overflow-hidden rounded-md border border-card-border bg-card-muted">
        <div className="flex flex-1 justify-end">
          {negatives.map((f) => (
            <div
              key={f.key}
              title={`${f.key}: ${formatForceValue(f.value)}`}
              style={{
                width: `${(Math.abs(f.value) / maxScale) * 50}%`,
                background: f.color,
                opacity: 0.85,
              }}
            />
          ))}
        </div>
        <div className="w-px bg-card-border" />
        <div className="flex flex-1">
          {positives.map((f) => (
            <div
              key={f.key}
              title={`${f.key}: ${formatForceValue(f.value)}`}
              style={{
                width: `${(f.value / maxScale) * 50}%`,
                background: f.color,
                opacity: 0.85,
              }}
            />
          ))}
        </div>
        <div
          className="absolute top-0 bottom-0 w-0.5"
          style={{
            left: `${50 + (sum / maxScale) * 50}%`,
            background: verdictTone,
            boxShadow: "0 0 0 1px var(--card)",
          }}
        />
      </div>
      {!hideLegend && (
        <div className="space-y-2">
          <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
            {FORCE_LABELS.map((f) => {
              const pull = describeForcePull(safe[f.key]);
              return (
                <div key={f.key} className="flex items-center justify-between gap-2 text-body-sm">
                  <span className="inline-flex items-center gap-2 text-muted">
                    <span
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-[2px]"
                      style={{ background: f.color }}
                    />
                    {f.label}
                  </span>
                  <span
                    className={`font-mono tabular-nums ${toneText(directionTone(pull.direction))}`}
                  >
                    {pull.label}
                  </span>
                </div>
              );
            })}
          </div>
          <p className="border-t border-card-border/60 pt-2 text-body-sm text-muted">
            Net balance:{" "}
            <span className={`font-mono font-semibold tabular-nums ${toneText(netTone)}`}>
              {formatForceValue(sum)} ({netDirection})
            </span>{" "}
            · Votes above +5 back Aye; below -5 vote Nay.
          </p>
        </div>
      )}
    </div>
  );
}
