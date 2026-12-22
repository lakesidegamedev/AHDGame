export const STATUS_LABELS: Record<string, string> = {
  proposed: "Proposed",
  floor_denied: "Floor Vote Declined",
  active: "Voting Open",
  passed_origin: "Passed Chamber",
  active_other: "Second Chamber Vote",
  active_both: "Both Chambers Voting",
  enrolled: "Awaiting President",
  signed: "Signed Into Law",
  vetoed: "Vetoed",
  veto_override: "Override Vote Open",
  cabinet_review: "Cabinet Review",
  override_shugiin: "Shugiin Override Vote",
  override_failed: "Veto Sustained",
  failed: "Failed",
  withdrawn: "Withdrawn",
};

export const STATUS_COLORS: Record<string, string> = {
  proposed: "bg-info/15 text-info border-info/30",
  active: "bg-warning/15 text-warning border-warning/30",
  passed_origin: "bg-info/15 text-info border-info/30",
  active_other: "bg-warning/15 text-warning border-warning/30",
  active_both: "bg-warning/15 text-warning border-warning/30",
  enrolled: "bg-primary/15 text-primary border-primary/30",
  cabinet_review: "bg-warning/15 text-warning border-warning/30",
  override_shugiin: "bg-warning/15 text-warning border-warning/30",
  signed: "bg-success/15 text-success border-success/30",
  vetoed: "bg-transparent text-foreground border-card-border",
  failed: "bg-error/20 text-error border-error/30",
  withdrawn: "bg-card-elevated text-muted border-card-border",
};

export function chamberLabel(c?: string | null): string {
  if (!c) return "Chamber";
  if (c === "house") return "House";
  if (c === "senate") return "Senate";
  if (c === "commons") return "Commons";
  if (c === "lords") return "Lords";
  if (c === "cabinet") return "Cabinet";
  return c.charAt(0).toUpperCase() + c.slice(1);
}

export const TIMELINE_STEPS = [
  { key: "proposed", label: "Proposed", dateField: "proposedAt" },
  { key: "active", label: "Origin Chamber Vote", dateField: "votingStartedAt" },
  { key: "passed_origin", label: "Passed Origin", dateField: "passedOriginAt" },
  { key: "active_other", label: "Second Chamber Vote", dateField: "otherChamberVotingStartedAt" },
  { key: "enrolled", label: "Sent to President", dateField: "sentToPresidentAt" },
  { key: "signed", label: "Signed / Enacted", dateField: "enactedAt" },
];

/**
 * Single-chamber legislatures (UK Commons, DE Bundestag, CN NPC, IE Dáil) build
 * their timeline at render time from the country's lower-chamber name — see
 * TimelineStepper's `unicameralSteps`. No per-country constant needed.
 *
 * JP bills pass both chambers of the Diet and enact immediately — there is no
 * executive veto step, so the "Sent to President" milestone is omitted.
 */
export const JP_TIMELINE_STEPS = [
  { key: "proposed", label: "Proposed", dateField: "proposedAt" },
  { key: "active", label: "Origin Chamber Vote", dateField: "votingStartedAt" },
  { key: "passed_origin", label: "Passed Origin", dateField: "passedOriginAt" },
  { key: "active_other", label: "Second Chamber Vote", dateField: "otherChamberVotingStartedAt" },
  { key: "signed", label: "Signed / Enacted", dateField: "enactedAt" },
];

export const JP_CABINET_TIMELINE_STEPS = [
  { key: "proposed", label: "Proposed", dateField: "proposedAt" },
  { key: "cabinet_review", label: "Cabinet Review", dateField: "votingStartedAt" },
  { key: "active", label: "Shugiin Vote", dateField: "votingStartedAt" },
  { key: "active_other", label: "Sangiin Vote", dateField: "otherChamberVotingStartedAt" },
  { key: "signed", label: "Signed / Enacted", dateField: "enactedAt" },
];

export const TERMINAL_STATUSES = [
  "floor_denied",
  "failed",
  "withdrawn",
  "vetoed",
  "override_failed",
];
