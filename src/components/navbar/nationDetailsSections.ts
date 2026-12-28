/**
 * Pure builder for the Nation dropdown's "National Details" links, grouped into
 * four ordered sub-sections (Government / Politics / Economy / Other). Consumed
 * by both the desktop `NationDropdown` and the mobile list in `Navbar`, so the
 * two stay in sync from one source. Conditional Politics items (presidential
 * election, party charters, referendums) are appended in that order only when
 * their option is supplied; empty sections are dropped.
 */
import { isDirectElection, type CountryId } from "@/lib/constants/countriesCore";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";
import { getCountryNavLabels } from "@/lib/country/countryNavLabels";
import { getCountryMapPath } from "@/lib/country/mapPaths";
import {
  budgetUrl,
  countryElectionsUrl,
  economyUrl,
  metricsUrl,
  partiesUrl,
  policyUrl,
  politicalMetricsUrl,
  politiciansUrl,
  referendumsUrl,
  regionUrl,
  scotusUrl,
  unionsUrl,
} from "@/lib/urls";
import { POLITICAL_METRIC_COUNTRY_IDS } from "@/lib/politicalMetrics/types";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

export type NationDetailItemId =
  | "executive"
  | "legislature"
  | "policy"
  | "scotus"
  | "parties"
  | "pacs"
  | "politicians"
  | "elections"
  | "presidentialElection"
  | "charters"
  | "referendums"
  | "politicalMetrics"
  | "economy"
  | "budget"
  | "centralBank"
  | "metrics"
  | "unions"
  | "map"
  | "homeRegion";

export interface NationDetailItem {
  id: NationDetailItemId;
  label: string;
  /**
   * Message id under the "nav" namespace. Absent for data-driven labels
   * (country-config names, charter labels), which render as-is.
   */
  labelKey?: string;
  href: string;
}

export interface NationDetailSection {
  title: "Government" | "Politics" | "Economy" | "Regions & Map" | "Other";
  /** Message id under the "nav" namespace for the section header. */
  titleKey: string;
  items: NationDetailItem[];
  /** When true, renderers may collapse this section behind a click-to-expand header. */
  collapsible?: boolean;
}

export interface NationDetailsOpts {
  /** Home region resolved from the active character and states collection. */
  homeState?: { id: string; countryId: string } | null;
  /** Active direct-election presidential race (direct-election countries only). */
  activePresidentElection?: { id: string; seatId?: string } | null;
  /** Resolved charter entry (active founders only). */
  charters?: { href: string; label: string } | null;
  /** True when a referendum is campaigning in this country. */
  hasActiveReferendumCampaign?: boolean;
  /** True when the unions feature is enabled - adds the Unions link to the Economy group. */
  unionsEnabled?: boolean;
  /** Active world preset so era-overridden legislature/executive labels resolve accurately. */
  preset?: string;
}

export function buildNationalDetailsSections(
  countryId: CountryId,
  opts: NationDetailsOpts = {}
): NationDetailSection[] {
  const config = getCountryNavLabels(countryId, opts.preset);

  // Traffic-ordered: election pages outdraw party pages, which outdraw the
  // politician roster (see the share breakdown above `sections` below).
  const politics: NationDetailItem[] = [
    {
      id: "elections",
      label: "Elections",
      labelKey: "menus.nation.elections",
      href:
        opts.homeState?.id?.trim() &&
        opts.homeState.countryId.toUpperCase() === countryId.toUpperCase()
          ? `${countryElectionsUrl(countryId)}?${new URLSearchParams({ state: displayCanadianRegionCode(opts.homeState.id) })}`
          : countryElectionsUrl(countryId),
    },
    {
      id: "parties",
      label: "Political Parties",
      labelKey: "menus.nation.parties",
      href: partiesUrl(countryId),
    },
    {
      id: "pacs",
      label: "PACs & Lobbies",
      href: "/pacs",
    },
    {
      id: "politicians",
      label: "Politicians",
      labelKey: "menus.nation.politicians",
      href: politiciansUrl(countryId),
    },
  ];
  // SP1 political registry — playable-pipeline countries only. Shipped without
  // a nav consumer originally; this is its primary entry point.
  const isPlayablePipeline = (POLITICAL_METRIC_COUNTRY_IDS as readonly string[]).includes(
    countryId
  );
  // Pushed ahead of Political Metrics deliberately: this link points at
  // /elections/[id], which is the #6 destination site-wide at 4.45% of all
  // pageviews, whereas the metrics registry barely registers.
  if (isDirectElection(config) && opts.activePresidentElection) {
    politics.push({
      id: "presidentialElection",
      label: "Presidential Election",
      labelKey: "menus.nation.presidentialElection",
      href: `/elections/${opts.activePresidentElection.seatId ?? opts.activePresidentElection.id}`,
    });
  }
  if (isPlayablePipeline) {
    politics.push({
      id: "politicalMetrics",
      label: "Political Metrics",
      labelKey: "menus.nation.politicalMetrics",
      href: politicalMetricsUrl(countryId),
    });
  }
  if (opts.charters) {
    politics.push({ id: "charters", label: opts.charters.label, href: opts.charters.href });
  }
  if (opts.hasActiveReferendumCampaign) {
    politics.push({
      id: "referendums",
      label: "Referendums",
      labelKey: "menus.nation.referendums",
      href: referendumsUrl(countryId),
    });
  }

  // Traffic-ordered: banking (formerly the country CB deep link) leads Economy.
  // The hub lists every central bank and private bank; CB pages stay deep-linked.
  const economy: NationDetailItem[] = [
    { id: "centralBank", label: "Banking", labelKey: "menus.nation.banking", href: "/banking" },
    {
      id: "economy",
      label: "Economy",
      labelKey: "menus.nation.economy",
      href: economyUrl(countryId),
    },
    {
      id: "budget",
      label: "National Budget",
      labelKey: "menus.nation.budget",
      href: budgetUrl(countryId),
    },
  ];
  // SP6: playables have exactly one metrics entry — the registry (Politics
  // section above). Non-playables keep the legacy National Metrics page.
  if (!isPlayablePipeline) {
    economy.push({
      id: "metrics",
      label: "National Metrics",
      labelKey: "menus.nation.metrics",
      href: metricsUrl(countryId),
    });
  }
  if (opts.unionsEnabled) {
    // Country-scoped unions roster (mirrors the other Economy-group links).
    economy.push({
      id: "unions",
      label: "Unions",
      labelKey: "menus.nation.unions",
      href: unionsUrl(countryId),
    });
  }

  // Section and item order reflects measured site traffic, not taxonomy:
  // Politics is the largest share (elections pages rank high site-wide);
  // "Other" is the Map alone, the gateway to the region cluster.
  // Map outranks every Government and Economy link and no longer sits last.
  // Its section title is still "Other" which undersells a top destination;
  // renaming or pinning it is a separate structural decision.
  const regionsItems: NationDetailItem[] = [
    {
      id: "map",
      label: "Regions & Map",
      labelKey: "menus.nation.map",
      href: getCountryMapPath(countryId),
    },
  ];
  if (
    opts.homeState?.id?.trim() &&
    opts.homeState.countryId.toUpperCase() === countryId.toUpperCase()
  ) {
    regionsItems.unshift({
      id: "homeRegion",
      label: `Your Region (${displayCanadianRegionCode(opts.homeState.id)})`,
      href: regionUrl(countryId, opts.homeState.id),
    });
  }
  const sections: NationDetailSection[] = [
    { title: "Politics", titleKey: "menus.nation.sections.politics", items: politics },
    {
      title: "Regions & Map",
      titleKey: "menus.nation.sections.other",
      items: regionsItems,
    },
    {
      title: "Government",
      titleKey: "menus.nation.sections.government",
      items: [
        { id: "legislature", label: config.legislatureName, href: config.legislaturePath },
        { id: "executive", label: config.executiveLabel, href: config.executivePath },
        {
          id: "policy",
          label: "Policy",
          labelKey: "menus.nation.policy",
          href: policyUrl(countryId),
        },
        ...(countryHasFeature("supremeCourtDocket", config.id) ||
        countryHasFeature("japanSupremeCourt", config.id)
          ? [
              {
                id: "scotus" as const,
                label: "Supreme Court",
                labelKey: "menus.nation.scotus",
                href: scotusUrl(countryId),
              },
            ]
          : []),
      ],
    },
    // Economy collapses behind a click-to-expand header — it carries the most
    // links (and the Unions page when that feature is on).
    {
      title: "Economy",
      titleKey: "menus.nation.sections.economy",
      collapsible: true,
      items: economy,
    },
  ];

  return sections.filter((s) => s.items.length > 0);
}
