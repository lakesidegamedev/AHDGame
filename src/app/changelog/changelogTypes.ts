// ─── Types ────────────────────────────────────────────────────────────────────

export interface ChangelogEntry {
  version: string;
  date: string;
  items: string[];
  categories: PublicCategory[];
}

interface PublicCategory {
  name: string;
  subcategories: PublicSubcategory[];
}

interface PublicSubcategory {
  name: string | null;
  items: string[];
}

// Icons and colors for public changelog categories
export const CATEGORY_META: Record<
  string,
  { icon: string; color: string; bg: string; border: string }
> = {
  Highlights: {
    icon: "✨",
    color: "text-primary",
    bg: "bg-primary/10",
    border: "border-primary/25",
  },
  Mechanics: {
    icon: "\u2699\uFE0F",
    color: "text-warning",
    bg: "bg-warning/10",
    border: "border-warning/25",
  },
  UI: {
    icon: "\uD83C\uDFA8",
    color: "text-info",
    bg: "bg-info/10",
    border: "border-info/25",
  },
  Content: {
    icon: "\uD83D\uDCDA",
    color: "text-secondary",
    bg: "bg-secondary/10",
    border: "border-secondary/25",
  },
  Platform: {
    icon: "\uD83D\uDD27",
    color: "text-success",
    bg: "bg-success/10",
    border: "border-success/25",
  },
  "Bug Fixes": {
    icon: "\uD83D\uDC1B",
    color: "text-warning",
    bg: "bg-warning/10",
    border: "border-warning/25",
  },
};

export interface AdminSection {
  heading: string;
  items: AdminItem[];
}

export interface AdminItem {
  text: string;
  indent: number;
}

export interface AdminBlock {
  version: string;
  date?: string;
  sections: AdminSection[];
}

export type ItemTag = "frontend" | "backend" | "both";
export type ItemImportance = "major" | "minor";
export type TagFilter = "all" | "frontend" | "backend" | "both";

export interface ClassifiedItem extends AdminItem {
  tag: ItemTag;
  importance: ItemImportance;
}

// ─── Classification signals ───────────────────────────────────────────────────

export const BE_SIGNALS = [
  "api/",
  " route",
  "endpoint",
  "collection",
  "mongodb",
  "cron",
  "turn system",
  "turn processor",
  "turn-based",
  "auth",
  "server-side",
  "schema",
  "seed",
  "sync-date",
  "recalibrate",
  "resolv",
  "spawn",
  "tally",
  "getdb",
  "getauth",
  "processturn",
  "ensur",
  "query",
  "index",
  "migration",
  "objectid",
  "matchedcount",
  "insertmany",
  "deletemany",
  "updateone",
  "findone",
  "gamestate",
  "gametime",
  "lastturnprocessed",
  "electedofficial",
  "leadershipelection",
  "perpetual",
  "bill lifecycle",
  "election cycle",
  "election resol",
  "election status",
  "ci lint",
  "eslint",
  "vitest",
  "no-country-literals",
  "react compiler",
  "post /api",
  "get /api",
  "database",
  "nomination",
  "useReducer",
  "withRouteError",
  "handleRouteError",
  "invalidatecache",
];

export const FE_SIGNALS = [
  "component",
  " page",
  " view",
  " tab",
  "button",
  " form",
  "modal",
  "dropdown",
  "chart",
  " bar",
  "badge",
  " card",
  " nav",
  "menu",
  "header",
  "layout",
  "animation",
  "hover",
  "responsive",
  " color",
  "theme",
  " icon",
  "svg",
  "tooltip",
  "timeline",
  " table",
  " list",
  "panel",
  " ui",
  "redesign",
  "mobile",
  "display",
  "useState",
  "useEffect",
  "usereducer",
  " style",
  "tailwind",
  "collapse",
  "expand",
  "search",
  " filter",
  "scroll",
  "skeleton",
  "loading",
  "spinner",
  "toast",
  "commons page",
  "parliament page",
  "public view",
  "admin view",
  "timeline",
  "ap-style",
  "ap/nyt",
  "results display",
  "primary results",
  "composition tab",
  "bills tab",
  "leadership tab",
  "version in",
  "mobile nav",
  "mobile menu",
  "year label",
  "label",
  "color-coded",
];

// Keywords that push a "Fixed" item to "major" importance
export const FIXED_MAJOR_SIGNALS = [
  "election",
  "vote",
  " seat",
  "resolution",
  "spawn",
  "cycle",
  "official",
  "auth",
  "endpoint",
  "commons page",
  "bill proposal",
  "insert-first",
  "data loss",
  "silent",
  "no-op",
  "stale clock",
  "self-heal",
  "incompleteness",
  "anchorin",
  "discrepancy",
  "seat count",
  "proposal auth",
  "senate class",
];

// ─── Styles ───────────────────────────────────────────────────────────────────

export const SECTION_COLORS: Record<string, { bg: string; text: string; dot: string }> = {
  Added: { bg: "bg-success/10", text: "text-success", dot: "bg-success" },
  Changed: { bg: "bg-info/10", text: "text-info", dot: "bg-info" },
  Fixed: { bg: "bg-warning/10", text: "text-warning", dot: "bg-warning" },
  Removed: { bg: "bg-error/10", text: "text-error", dot: "bg-error" },
  Deprecated: { bg: "bg-warning/10", text: "text-warning", dot: "bg-warning" },
  Security: { bg: "bg-secondary/10", text: "text-secondary", dot: "bg-secondary" },
  Refactored: { bg: "bg-info/10", text: "text-info", dot: "bg-info" },
  Technical: { bg: "bg-secondary/10", text: "text-secondary", dot: "bg-secondary" },
};

export const DEFAULT_SECTION = { bg: "bg-card", text: "text-muted", dot: "bg-muted" };

export const TAG_STYLES: Record<ItemTag, { label: string; classes: string }> = {
  frontend: { label: "FE", classes: "bg-info/10 text-info border-info/25" },
  backend: { label: "BE", classes: "bg-success/10 text-success border-success/25" },
  both: { label: "BE+FE", classes: "bg-secondary/10 text-secondary border-secondary/25" },
};
