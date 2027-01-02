import type { CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { OverviewCounts } from "@/lib/country/overviewCounts";
import { approvalUrl, budgetUrl, countryElectionsUrl, referendumsUrl } from "@/lib/urls";

export interface CountryAdvisoryInput {
  countryId: CountryId;
  counts: OverviewCounts | null;
  approval: number | null;
  activePresidentElection?: { id: string; seatId?: string; status: string } | null;
}

/**
 * Pure derivation of factual, non-blocking live signals shown on the Country
 * Overview. Emits items only when already-loaded metrics genuinely cross a
 * noteworthy threshold; returns `[]` in healthy, calm states. Every item keeps
 * deliberate strategy choices open (e.g. intentional deficit spending).
 */
export function buildCountryAdvisories({
  countryId,
  counts,
  approval,
  activePresidentElection,
}: CountryAdvisoryInput): CountryAdvisoryItem[] {
  const items: CountryAdvisoryItem[] = [];
  const lower = countryId.toLowerCase();

  if (
    counts?.coldWarDefcon != null &&
    Number.isFinite(counts.coldWarDefcon) &&
    counts.coldWarDefcon <= 2
  ) {
    items.push({
      id: "cold-war-defcon",
      tag: "Defcon",
      tone: "error",
      summary: `Readiness escalated to DEFCON ${counts.coldWarDefcon}.`,
      detail: "War is close. Check your stances and diplomacy.",
      actionLabel: "Foreign affairs",
      href: `/country/${lower}/executive?tab=foreign`,
    });
  }

  if (activePresidentElection && activePresidentElection.status !== "upcoming") {
    items.push({
      id: "presidential-election",
      tag: "Election",
      tone: "warning",
      summary: "Presidential election voting is under way.",
      actionLabel: "View race",
      href: `/elections/${activePresidentElection.seatId ?? activePresidentElection.id}`,
    });
  }

  if (counts?.activeElections && counts.activeElections > 0) {
    const n = counts.activeElections;
    items.push({
      id: "active-elections",
      tag: "Elections",
      tone: "warning",
      summary: `${n} ${n === 1 ? "election is" : "elections are"} under way.`,
      actionLabel: "Elections",
      href: countryElectionsUrl(countryId),
    });
  }

  if (
    counts?.budgetBalancePctGdp != null &&
    Number.isFinite(counts.budgetBalancePctGdp) &&
    counts.budgetBalancePctGdp <= -3
  ) {
    items.push({
      id: "fiscal-deficit",
      tag: "Fiscal",
      tone: "warning",
      summary: `Budget deficit at ${counts.budgetBalancePctGdp.toFixed(1)}% of GDP.`,
      detail: "Raise taxes or cut spending to close it.",
      actionLabel: "Review budget",
      href: budgetUrl(countryId),
    });
  }

  if (approval != null && Number.isFinite(approval) && approval < 40) {
    items.push({
      id: "low-approval",
      tag: "Approval",
      tone: "warning",
      summary: `Government approval is ${approval.toFixed(1)}%.`,
      detail: "See what is dragging it down.",
      actionLabel: "Approval breakdown",
      href: approvalUrl(countryId),
    });
  }

  if (counts?.activeReferendums && counts.activeReferendums > 0) {
    const n = counts.activeReferendums;
    items.push({
      id: "active-referendums",
      tag: "Referendum",
      tone: "info",
      summary: `${n} national ${n === 1 ? "referendum is" : "referendums are"} campaigning.`,
      actionLabel: "Referendums",
      href: referendumsUrl(countryId),
    });
  }

  return items;
}
