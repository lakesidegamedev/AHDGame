import { Clock } from "lucide-react";
import { useDeadlineLabel } from "./useDeadlineLabel";

export function DeadlineCountdown({
  deadline,
  deadlineTurn,
  kind,
}: {
  deadline: string | null;
  deadlineTurn?: number | null;
  kind?: "vote" | "presidentialAction";
}) {
  const { text, expired, pending, turnLabel } = useDeadlineLabel(deadline, deadlineTurn, kind);
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-body-sm tabular-nums font-medium ${
        expired ? "text-error" : pending ? "text-muted" : "text-primary"
      }`}
      title={turnLabel}
    >
      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {text}
    </span>
  );
}
