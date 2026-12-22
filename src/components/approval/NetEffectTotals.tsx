import { formatScore } from "@/lib/ui/numbers";
import { toneForDelta, toneText } from "@/lib/ui/tone";

function signedClass(value: number): string {
  return `mt-0.5 font-semibold tabular-nums ${toneText(toneForDelta(value))}`;
}

/** Net approval and net margin totals beside an approval effects list. */
export function NetEffectTotals({
  approvalLabel,
  netApproval,
  netMargin,
}: {
  approvalLabel: string;
  netApproval: number;
  netMargin: number;
}) {
  return (
    <div className="flex flex-wrap gap-2.5 text-right text-body-sm">
      <div className="rounded-lg border border-card-border bg-background/60 px-3 py-1.5">
        <div className="text-body-sm font-medium text-muted">{approvalLabel}</div>
        <div className={signedClass(netApproval)}>
          {netApproval > 0 ? "+" : ""}
          {formatScore(netApproval, 1)}
        </div>
      </div>
      <div className="rounded-lg border border-card-border bg-background/60 px-3 py-1.5">
        <div className="text-body-sm font-medium text-muted">Net margin impact</div>
        <div className={signedClass(netMargin)}>
          {netMargin > 0 ? "+" : ""}
          {formatScore(netMargin, 1)} pts
        </div>
      </div>
    </div>
  );
}
