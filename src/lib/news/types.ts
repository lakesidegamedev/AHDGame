// Shared client-safe news feed types and wire category constants.
import type { NewsCategory } from "@/lib/db/types/newsPost";

export type NewsTabFeed = "article" | "wire" | "advertisement";

export const WIRE_NEWS_CATEGORIES: readonly NewsCategory[] = [
  "executive",
  "legislation",
  "election",
  "judicial",
  "sovereign",
  "general",
];

export function isWireNewsCategory(value: string | null | undefined): value is NewsCategory {
  return typeof value === "string" && (WIRE_NEWS_CATEGORIES as readonly string[]).includes(value);
}

export interface WireItem {
  id: string;
  type:
    | "corporation_founded"
    | "corporation_relocated"
    | "corporation_dissolved"
    | "bond_issued"
    | "dividend_changed"
    | "corp_credit_rating"
    | "system_news"
    | "pvp_action";
  headline: string;
  timestamp: string;
  href?: string;
}
