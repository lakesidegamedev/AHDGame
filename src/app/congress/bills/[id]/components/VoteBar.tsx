import { pillClass } from "@/components/ui/selectedState";
import { useDeadlineLabel } from "./useDeadlineLabel";
import { VoteShiftPreview } from "@/components/bills/VoteShiftPreview";
import type { VoteShiftPreview as VoteShiftPreviewData } from "@/lib/legislature/voteShiftPreview";

export function VoteBar({
  votesFor,
  votesAgainst,
  votesAbstain,
  label,
  deadline,
  deadlineTurn,
  myVote,
  canVote,
  onVote,
  omitAbstain = false,
  requiredPct,
  requiredLabel,
  shiftPreview,
}: {
  votesFor: number;
  votesAgainst: number;
  votesAbstain: number;
  label: string;
  deadline: string | null;
  /** Stored closing turn; the engine closes the vote on this, not on the date. */
  deadlineTurn?: number | null;
  myVote: "for" | "against" | "abstain" | null;
  canVote: boolean;
  onVote?: (v: "for" | "against" | "abstain") => void;
  /** When true, only For / Against buttons (e.g. veto override). */
  omitAbstain?: boolean;
  /** If set, draws a threshold marker at this % and shows a "Needs X%" label. */
  requiredPct?: number;
  /** When set, the threshold flag shows this text instead of the raw percentage. */
  requiredLabel?: string;
  /** What Aye and Nay would do to the viewer's positions; shown above the buttons. */
  shiftPreview?: VoteShiftPreviewData | null;
}) {
  const total = votesFor + votesAgainst + votesAbstain || 1;
  const pctFor = (votesFor / total) * 100;
  const pctAgn = (votesAgainst / total) * 100;
  const pctAbs = (votesAbstain / total) * 100;
  const countdown = useDeadlineLabel(deadline, deadlineTurn);

  return (
    <div className="rounded-xl border border-card-border bg-card p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h3 className="text-body-lg font-semibold">{label}</h3>
        {deadline && (
          <span
            className={`text-body-sm tabular-nums font-mono ${countdown.expired ? "text-error" : countdown.pending ? "text-muted" : "text-warning"}`}
            title={deadlineTurn != null ? `Voting closes turn ${deadlineTurn}` : undefined}
          >
            ⏱ {countdown.text}
          </span>
        )}
      </div>

      {/* Bar */}
      <div className="relative">
        <div className="flex h-3 w-full overflow-hidden rounded-full bg-card-border gap-px">
          <div
            style={{ width: `${pctFor}%`, backgroundColor: "#22c55e" }}
            className="transition-all"
          />
          <div
            style={{ width: `${pctAgn}%`, backgroundColor: "#ef4444" }}
            className="transition-all"
          />
          <div
            style={{ width: `${pctAbs}%`, backgroundColor: "#6b7280" }}
            className="transition-all"
          />
        </div>
        {requiredPct !== undefined && (
          <div
            className="absolute top-[-4px] bottom-[-4px] w-[2px] rounded-full bg-warning"
            style={{ left: `calc(${requiredPct}% - 1px)` }}
          />
        )}
      </div>

      <div className="flex flex-wrap gap-4 text-body-sm">
        <span className="text-success">
          ✓ {votesFor} For ({pctFor.toFixed(0)}%)
        </span>
        <span className="text-error">
          ✗ {votesAgainst} Against ({pctAgn.toFixed(0)}%)
        </span>
        {votesAbstain > 0 && <span className="text-muted">– {votesAbstain} Abstain</span>}
        {(requiredLabel !== undefined || requiredPct !== undefined) && (
          <span className="text-warning font-medium">
            ⚑ {requiredLabel ?? `${requiredPct}% needed to pass`}
          </span>
        )}
      </div>

      {myVote && (
        <p className="text-body-sm text-muted">
          Your vote:{" "}
          <span
            className={`font-semibold ${myVote === "for" ? "text-success" : myVote === "against" ? "text-error" : "text-muted"}`}
          >
            {myVote}
          </span>
          {canVote && <span className="ml-2 text-muted/60">(click below to change)</span>}
        </p>
      )}

      {canVote && onVote && (
        <VoteShiftPreview preview={shiftPreview} currentVote={myVote} className="pt-1" />
      )}

      {canVote && onVote && (
        <div className="space-y-1.5 pt-1">
          <div className="flex gap-2">
            {(omitAbstain
              ? (["for", "against"] as const)
              : (["for", "against", "abstain"] as const)
            ).map((v) => (
              <button
                key={v}
                onClick={() => onVote(v)}
                aria-pressed={myVote === v}
                title={
                  v === "against"
                    ? "Voting Nay on a bill that passes applies the inverse voter-group approval impact at 50% weight."
                    : v === "for"
                      ? "Voting Aye on a bill that passes applies the full voter-group approval impact."
                      : "Abstaining has no voter-group approval impact."
                }
                className={`min-h-12 flex-1 border px-1 py-2 text-body disabled:opacity-50 ${pillClass(myVote === v)} ${myVote === v ? "border-primary" : "border-card-border"}`}
              >
                {v === "for" ? "✓ For" : v === "against" ? "✗ Against" : "– Abstain"}
              </button>
            ))}
          </div>
          <p className="text-caption text-muted">
            On passage, Aye votes take full voter-group approval shifts and Nay votes take inverted
            shifts at 50% weight (Abstain: 0).
          </p>
        </div>
      )}
    </div>
  );
}
