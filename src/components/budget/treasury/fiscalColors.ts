// Calm theme-token ramps shared across budget breakdowns, stacked bars, and fiscal flow.
export const REV_COLORS = [
  "var(--primary)",
  "var(--info)",
  "var(--success)",
  "var(--warning)",
  "var(--gold)",
  "var(--primary-dark)",
  "var(--info-muted)",
  "var(--success-muted)",
  "var(--warning-muted)",
  "var(--muted)",
] as const;

export const SPEND_COLORS = [
  "var(--info)",
  "var(--primary)",
  "var(--warning)",
  "var(--success)",
  "var(--error)",
  "var(--gold)",
  "var(--info-muted)",
  "var(--primary-dark)",
  "var(--muted)",
] as const;

// Calm semantic bar classes for stacked breakdown charts.
export const FISCAL_BAR_CLASSES = [
  "bg-primary/70",
  "bg-info/70",
  "bg-success/70",
  "bg-warning/70",
  "bg-error/70",
  "bg-muted/60",
] as const;
