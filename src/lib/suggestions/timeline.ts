import type {
  Suggestion,
  SuggestionStatus,
  SuggestionUpdateStage,
} from "@/lib/db/types/suggestion";

type TimelineSource = Pick<
  Suggestion,
  "createdAt" | "status" | "statusChangedAt" | "statusHistory" | "mergedInto" | "mergedAt"
>;

const REVIEW_WINDOW_MS = 72 * 60 * 60 * 1000;

export interface SuggestionTimelineEvent {
  kind:
    | "submitted"
    | "reopened"
    | "planned"
    | "in_progress"
    | "completed"
    | "not_implementing"
    | "merged"
    | "update";
  at: string;
  message?: string;
  stage?: SuggestionUpdateStage;
}

function publicStatus(status: string): SuggestionStatus | undefined {
  switch (status) {
    case "not_reviewed":
    case "planned":
    case "in_progress":
    case "completed":
    case "not_implementing":
      return status;
    case "implemented":
      return "completed";
  }
}

export function suggestionTimeline(suggestion: TimelineSource): SuggestionTimelineEvent[] {
  const submittedAt = suggestion.createdAt.getTime();
  const events: SuggestionTimelineEvent[] = [
    { kind: "submitted", at: suggestion.createdAt.toISOString() },
  ];
  let previousStatus: SuggestionStatus = "not_reviewed";
  let lastChange = submittedAt;
  const history = (suggestion.statusHistory ?? [])
    .map((entry) => ({ ...entry, time: new Date(entry.at).getTime() }))
    .filter((entry) => entry.time >= submittedAt)
    .sort((a, b) => a.time - b.time);

  for (const entry of history) {
    const status = publicStatus(entry.status);
    const message = entry.publicUpdate?.trim();
    const stage =
      entry.publicUpdateStage === "testing" || entry.publicUpdateStage === "live"
        ? entry.publicUpdateStage
        : undefined;
    const publicCopy = message ? { message, ...(stage && { stage }) } : {};
    const at = new Date(entry.time).toISOString();
    if (entry.event === "merged") {
      events.push({ kind: "merged", at, ...publicCopy });
      previousStatus = "not_implementing";
      lastChange = entry.time;
    } else if (
      status &&
      status !== previousStatus &&
      entry.event !== "update" &&
      !entry.note?.startsWith("content update:")
    ) {
      events.push({
        kind: status === "not_reviewed" ? "reopened" : status,
        at,
        ...publicCopy,
      });
      previousStatus = status;
      lastChange = entry.time;
    } else if (message) {
      events.push({ kind: "update", at, ...publicCopy });
    }
  }

  const currentStatus = publicStatus(suggestion.status);
  const changedAt = suggestion.statusChangedAt?.getTime();
  if (
    !suggestion.mergedInto &&
    currentStatus &&
    currentStatus !== previousStatus &&
    changedAt !== undefined &&
    changedAt >= lastChange
  ) {
    events.push({
      kind: currentStatus === "not_reviewed" ? "reopened" : currentStatus,
      at: new Date(changedAt).toISOString(),
    });
    events.sort((a, b) => a.at.localeCompare(b.at));
  }
  if (
    suggestion.mergedInto &&
    suggestion.mergedAt &&
    !events.some((event) => event.kind === "merged") &&
    suggestion.mergedAt.getTime() >= submittedAt
  ) {
    events.push({ kind: "merged", at: suggestion.mergedAt.toISOString() });
    events.sort((a, b) => a.at.localeCompare(b.at));
  }
  return events;
}

export interface SuggestionReview {
  dueAt: string;
  decidedAt: string | null;
}

export function suggestionReview(suggestion: TimelineSource): SuggestionReview {
  const firstDecision = suggestionTimeline(suggestion).find(
    ({ kind }) => kind !== "submitted" && kind !== "update" && kind !== "reopened"
  );
  return {
    dueAt: new Date(suggestion.createdAt.getTime() + REVIEW_WINDOW_MS).toISOString(),
    decidedAt: firstDecision?.at ?? null,
  };
}
