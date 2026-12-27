import { getEconomicPositionName, positionBucketColorClass } from "@/lib/utils/politics";

export function formatNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return String(n);
}

export function getLeanLabel(lean: number): string {
  return getEconomicPositionName(lean);
}

export function getLeanColor(lean: number): string {
  return positionBucketColorClass(lean, "economic");
}

export function appealColor(appeal: number): string {
  if (appeal >= 35) return "text-success";
  if (appeal >= 20) return "text-warning";
  if (appeal >= 10) return "text-warning";
  return "text-error";
}

export function appealBand(appeal: number): string {
  if (appeal >= 35) return "Strong";
  if (appeal >= 20) return "Moderate";
  if (appeal >= 10) return "Weak";
  return "Very weak";
}

/** Fill class for an appeal meter, matching appealColor's bands. */
export function appealFill(appeal: number): string {
  if (appeal >= 35) return "bg-success";
  if (appeal >= 20) return "bg-warning";
  if (appeal >= 10) return "bg-warning";
  return "bg-error";
}

const NEUTRAL_PARTY_HEX = "#9CA3AF";
const LEGACY_PARTY_HEX: Record<string, string> = { democrat: "#3b82f6", republican: "#ef4444" };

/** Display hex for a party: the stored color, else the legacy named color, else neutral gray. */
export function partyHex(
  colors: Record<string, string> | undefined,
  party: string | null | undefined
): string {
  if (!party) return NEUTRAL_PARTY_HEX;
  return colors?.[party] ?? LEGACY_PARTY_HEX[party] ?? NEUTRAL_PARTY_HEX;
}

export function partyColor(party: string): string {
  if (party === "democrat") return "text-info";
  if (party === "republican") return "text-error";
  return "text-secondary";
}

export function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const CATEGORY_ICONS: Record<string, string> = {
  race: "👥",
  gender: "⚧",
  education: "🎓",
  wealth: "💰",
  age: "📅",
  ideology: "🧭",
  voterGroups: "🗳️",
};
