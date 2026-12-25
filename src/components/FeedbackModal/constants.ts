import type { SuggestionCategory, SuggestionGameSystem } from "@/lib/db/types/suggestion";

export const inputBase =
  "w-full rounded-lg border border-card-border bg-background px-4 py-2.5 text-body placeholder:text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary transition-colors duration-150";

export const BUG_CATEGORY_LABELS: Record<string, string> = {
  ui_ux: "UI / UX",
  performance: "Performance",
  data_display: "Wrong or missing data",
  authentication: "Login / Account",
  elections: "Elections",
  congress_bills: "Congress & Bills",
  parties: "Political Parties",
  npps: "NPPs (AI politicians)",
  map: "Map",
  actions: "Actions / Turn",
  notifications: "Notifications",
  other: "Other",
};

export const SUGGESTION_CATEGORY_LABELS: Record<SuggestionCategory, string> = {
  feature_request: "New feature",
  ui_improvement: "UI improvement",
  game_balance: "Game balance",
  new_content: "New content / variety",
  accessibility: "Accessibility",
  other: "Other",
};

export const SUGGESTION_GAME_SYSTEM_LABELS: Record<SuggestionGameSystem, string> = {
  elections: "Elections",
  legislature: "Congress / Legislature",
  executive: "Executive / White House",
  judiciary: "Courts / Judiciary",
  economy: "Economy & markets",
  corporations: "Corporations",
  parties: "Political parties",
  npps: "NPPs",
  map_geo: "Map & geography",
  combat_or_military: "Combat / Military",
  diplomacy: "Diplomacy",
  onboarding_account: "Account / onboarding",
  notifications: "Notifications",
  meta_other: "Other / meta",
};

export const SUGGESTION_CATEGORY_COLORS: Record<SuggestionCategory, string> = {
  feature_request: "bg-success/15 text-success border-success/30",
  ui_improvement: "bg-info/15 text-info border-info/30",
  game_balance: "bg-warning/15 text-warning border-warning/30",
  new_content: "bg-secondary/15 text-secondary border-secondary/30",
  accessibility: "bg-primary/15 text-primary border-primary/30",
  other: "bg-muted/15 text-muted border-muted/30",
};

export const GAME_SYSTEM_COLORS: Record<SuggestionGameSystem, string> = {
  elections: "bg-primary/15 text-primary",
  legislature: "bg-info/15 text-info",
  executive: "bg-secondary/15 text-secondary",
  judiciary: "bg-secondary/15 text-secondary",
  economy: "bg-warning/15 text-warning",
  corporations: "bg-warning/15 text-warning",
  parties: "bg-info/15 text-info",
  npps: "bg-success/15 text-success",
  map_geo: "bg-success/15 text-success",
  combat_or_military: "bg-error/15 text-error",
  diplomacy: "bg-secondary/15 text-secondary",
  onboarding_account: "bg-card-elevated text-muted",
  notifications: "bg-success/15 text-success",
  meta_other: "bg-muted/15 text-muted",
};
