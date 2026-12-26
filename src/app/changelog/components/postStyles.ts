import type { ChangelogBadge, DevArea } from "@/lib/changelog/types";

/**
 * Both maps are keyed by the full union, so adding a value to BADGE_VALUES or
 * AREA_VALUES fails the build here until it has a label and a colour. That is
 * deliberate: it is what stops a newly accepted value from rendering as an
 * unstyled chip. The feed's filter pills are built from these maps for the same
 * reason, so a value can never be filterable but unstyled, or styled but
 * unfilterable.
 */

export const BADGE_STYLES: Record<ChangelogBadge, { label: string; classes: string }> = {
  major: {
    label: "Major",
    classes: "bg-primary/15 text-primary border-primary/30",
  },
  minor: {
    label: "Minor",
    classes: "bg-info/10 text-info border-info/25",
  },
  patch: {
    label: "Patch",
    classes: "bg-secondary/10 text-secondary border-secondary/25",
  },
  hotfix: {
    label: "Hotfix",
    classes: "bg-warning/10 text-warning border-warning/25",
  },
};

export const AREA_STYLES: Record<DevArea, { label: string; classes: string }> = {
  backend: {
    label: "Backend",
    classes: "bg-success/10 text-success border-success/25",
  },
  frontend: {
    label: "Frontend",
    classes: "bg-info/10 text-info border-info/25",
  },
  fullstack: {
    label: "Full-stack",
    classes: "bg-secondary/10 text-secondary border-secondary/25",
  },
  engine: {
    label: "Engine",
    classes: "bg-warning/10 text-warning border-warning/25",
  },
};

export const TAG_CHIP_CLASSES =
  "rounded-full border border-card-border bg-background px-2 py-0.5 text-body-sm font-medium text-muted";
