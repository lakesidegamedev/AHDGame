"use client";

import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";

import { Suspense, type ComponentType } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getCountryOfficeConfig } from "@/lib/constants/countryOfficesClient";

import { LegislatureSkeleton } from "./LegislatureSkeleton";
import { FallbackBillsSection } from "./FallbackBillsSection";
import FederationDecisionPanel from "./FederationDecisionPanel";
import RussianConstitutionalDecisionPanel from "./RussianConstitutionalDecisionPanel";
import BulgarianConstitutionalDecisionPanel from "./BulgarianConstitutionalDecisionPanel";
import RomanianElectoralDecisionPanel from "./RomanianElectoralDecisionPanel";
import HungarianElectoralDecisionPanel from "./HungarianElectoralDecisionPanel";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

const LegislatureFallback = (_props: { name?: string }) => <LegislatureSkeleton />;

const UKParliamentPage = dynamic(
  () => import("./UKParliamentPage").then((m) => ({ default: m.UKParliamentPage })),
  { ssr: false, loading: () => <LegislatureSkeleton /> }
);
const DEBundestagPage = dynamic(
  () => import("./DEBundestagPage").then((m) => ({ default: m.DEBundestagPage })),
  { ssr: false, loading: () => <LegislatureSkeleton /> }
);
const JPDietPage = dynamic(() => import("./JPDietPage").then((m) => ({ default: m.JPDietPage })), {
  ssr: false,
  loading: () => <LegislatureSkeleton />,
});
const IEOireachtasPage = dynamic(
  () => import("./IEOireachtasPage").then((m) => ({ default: m.IEOireachtasPage })),
  { ssr: false, loading: () => <LegislatureSkeleton /> }
);
const CNNpcPage = dynamic(() => import("./CNNpcPage").then((m) => ({ default: m.CNNpcPage })), {
  ssr: false,
  loading: () => <LegislatureSkeleton />,
});
const RUSupremeSovietPage = dynamic(
  () => import("./RUSupremeSovietPage").then((m) => ({ default: m.RUSupremeSovietPage })),
  { ssr: false, loading: () => <LegislatureSkeleton /> }
);
const SingleChamberParliamentPage = dynamic(
  () =>
    import("./SingleChamberParliamentPage").then((m) => ({
      default: m.SingleChamberParliamentPage,
    })),
  { ssr: false, loading: () => <LegislatureSkeleton /> }
);
const DDVolkskammerPage = dynamic(
  () => import("./DDVolkskammerPage").then((m) => ({ default: m.DDVolkskammerPage })),
  { ssr: false, loading: () => <LegislatureSkeleton /> }
);
const NGAssemblyPage = dynamic(
  () => import("./NGAssemblyPage").then((m) => ({ default: m.NGAssemblyPage })),
  { ssr: false, loading: () => <LegislatureSkeleton /> }
);

/** Registry of legislature page components keyed by country ID. */
const LEGISLATURE_COMPONENTS: Partial<
  Record<CountryId, ComponentType<{ countryId: CountryId; ruColdWarSeats?: number }>>
> = {
  UK: UKParliamentPage,
  DE: DEBundestagPage,
  JP: JPDietPage,
  IE: IEOireachtasPage,
  CN: CNNpcPage,
  RU: RUSupremeSovietPage,
  DD: DDVolkskammerPage,
  NG: NGAssemblyPage,
  SCO: SingleChamberParliamentPage,
  WAL: SingleChamberParliamentPage,
  QC: SingleChamberParliamentPage,
  AB: SingleChamberParliamentPage,
  RTX: SingleChamberParliamentPage,
  NEN: SingleChamberParliamentPage,
  RCA: SingleChamberParliamentPage,
  CA: SingleChamberParliamentPage,
};

interface RuModernLegislatureConfig {
  governmentTypeLabel: string;
  descriptor: string;
  lowerChamber: {
    key?: string;
    name: string;
    seats: number;
    description: string;
  };
  upperChamber?: {
    key?: string;
    name: string;
    seats: number;
    description: string;
    elected?: boolean;
  };
}

interface Props {
  countryId: CountryId;
  legislatureName?: string;
  generic?: boolean;
  lowerChamberKey?: string;
  ruModernConfig?: RuModernLegislatureConfig;
  hungarianElectoralDecisions?: boolean;
  romanianElectoralDecision?: boolean;
  bulgarianConstitutionalDecision?: boolean;
  ruColdWarSeats?: number;
  preset?: string;
  overviewConfig?: {
    governmentTypeLabel?: string;
    descriptor?: string;
    lowerChamber: { key?: string; name: string; seats: number; description?: string };
    upperChamber?: { key?: string; name: string; seats: number; description?: string };
  };
}

export default function LegislatureClient({
  countryId,
  legislatureName,
  generic,
  lowerChamberKey,
  ruModernConfig,
  overviewConfig,
  hungarianElectoralDecisions,
  romanianElectoralDecision,
  bulgarianConstitutionalDecision,
  ruColdWarSeats,
  preset,
}: Props) {
  const t = useTranslations("worldConflicts.russianLegislature");
  const displayedName =
    legislatureName ?? getCountryOfficeConfig(countryId, preset).legislature.name;
  const isRuNonSoviet =
    countryHasFeature("ruUi", countryId) &&
    lowerChamberKey !== undefined &&
    lowerChamberKey !== "sovietOfTheUnion";
  const PageComponent = isRuNonSoviet ? undefined : LEGISLATURE_COMPONENTS[countryId];

  if (PageComponent && !generic) {
    return (
      <div className="min-h-[720px]">
        <Suspense fallback={<LegislatureFallback name={displayedName} />}>
          <PageComponent countryId={countryId} ruColdWarSeats={ruColdWarSeats} />
        </Suspense>
      </div>
    );
  }

  if (isRuNonSoviet && !generic) {
    return (
      <div className="min-h-screen bg-background px-4 py-6 text-foreground sm:px-6 lg:px-8">
        <div className="mx-auto max-w-4xl space-y-6">
          <header className="space-y-2 rounded-xl border border-card-border bg-card p-5 sm:p-6">
            {ruModernConfig?.governmentTypeLabel && (
              <p className="text-body-sm font-medium text-muted">
                {ruModernConfig.governmentTypeLabel}
              </p>
            )}
            <h1 data-coach="nav-legislature" className="text-heading font-bold text-foreground">
              {displayedName}
            </h1>
            {ruModernConfig?.descriptor && (
              <p className="text-body leading-relaxed text-muted">{ruModernConfig.descriptor}</p>
            )}
          </header>
          {ruModernConfig && (
            <div className="grid gap-4 sm:grid-cols-2">
              <section className="space-y-2 rounded-xl border border-card-border bg-card p-5">
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="text-body-lg font-semibold text-foreground">
                    {ruModernConfig.lowerChamber.name}
                  </h2>
                  <span className="text-body-sm font-semibold tabular-nums text-muted">
                    {ruModernConfig.lowerChamber.seats} seats
                  </span>
                </div>
                <p className="text-body-sm leading-relaxed text-muted">
                  {ruModernConfig.lowerChamber.description}
                </p>
              </section>
              {ruModernConfig.upperChamber && (
                <section className="space-y-2 rounded-xl border border-card-border bg-card p-5">
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 className="text-body-lg font-semibold text-foreground">
                      {ruModernConfig.upperChamber.name}
                    </h2>
                    <span className="text-body-sm font-semibold tabular-nums text-muted">
                      {ruModernConfig.upperChamber.seats} seats
                    </span>
                  </div>
                  <p className="text-body-sm leading-relaxed text-muted">
                    {ruModernConfig.upperChamber.description}
                  </p>
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (countryHasFeature("ruUi", countryId) && generic) {
    return (
      <div className="min-h-screen bg-background px-4 py-6 text-foreground sm:px-6 lg:px-8">
        <div className="mx-auto max-w-3xl space-y-6">
          <header className="space-y-3 rounded-xl border border-card-border bg-card p-5 sm:p-6">
            <p className="text-body font-medium text-muted">{t("eyebrow")}</p>
            <h1 className="text-heading font-bold">{displayedName}</h1>
            <p className="text-body leading-relaxed text-muted">{t("overview")}</p>
            <p className="text-body leading-relaxed text-muted">{t("eligibility")}</p>
          </header>
          <RussianConstitutionalDecisionPanel />
          <FederationDecisionPanel countryId={countryId} legislatureName={displayedName} embedded />
        </div>
      </div>
    );
  }

  if (countryHasFeature("csUi", countryId) || countryHasFeature("yuUi", countryId)) {
    return <FederationDecisionPanel countryId={countryId} legislatureName={displayedName} />;
  }

  if (countryHasFeature("bgUi", countryId) && bulgarianConstitutionalDecision)
    return <BulgarianConstitutionalDecisionPanel />;

  if (countryHasFeature("roUi", countryId) && romanianElectoralDecision)
    return <RomanianElectoralDecisionPanel />;

  // Countries without a dedicated legislature component
  if (countryHasFeature("huUi", countryId) && hungarianElectoralDecisions)
    return (
      <div className="space-y-6">
        <HungarianElectoralDecisionPanel />
        <HungarianElectoralDecisionPanel kind="system2011" />
      </div>
    );
  const fallbackOverview = overviewConfig ?? ruModernConfig;
  const fallbackChambers = fallbackOverview
    ? [
        ...(fallbackOverview.lowerChamber.key
          ? [{ key: fallbackOverview.lowerChamber.key, name: fallbackOverview.lowerChamber.name }]
          : []),
        ...(fallbackOverview.upperChamber?.key
          ? [{ key: fallbackOverview.upperChamber.key, name: fallbackOverview.upperChamber.name }]
          : []),
      ]
    : [];
  return (
    <div className="min-h-screen bg-background px-4 py-6 text-foreground sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="space-y-2 rounded-xl border border-card-border bg-card p-5 sm:p-6">
          {fallbackOverview?.governmentTypeLabel && (
            <p className="text-body-sm font-medium text-muted">
              {fallbackOverview.governmentTypeLabel}
            </p>
          )}
          <h1 data-coach="nav-legislature" className="text-heading font-bold text-foreground">
            {displayedName}
          </h1>
          {fallbackOverview?.descriptor ? (
            <p className="text-body leading-relaxed text-muted">{fallbackOverview.descriptor}</p>
          ) : (
            <p className="text-body leading-relaxed text-muted">
              National legislature of {getCountryDisplayName(countryId, preset)}.
            </p>
          )}
        </header>
        {fallbackOverview && (
          <div
            className={`grid gap-4 ${fallbackOverview.upperChamber ? "sm:grid-cols-2" : "sm:grid-cols-1"}`}
          >
            <section className="space-y-2 rounded-xl border border-card-border bg-card p-5">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-body-lg font-semibold text-foreground">
                  {fallbackOverview.lowerChamber.name}
                </h2>
                <span className="text-body-sm font-semibold tabular-nums text-muted">
                  {fallbackOverview.lowerChamber.seats} seats
                </span>
              </div>
              {fallbackOverview.lowerChamber.description && (
                <p className="text-body-sm leading-relaxed text-muted">
                  {fallbackOverview.lowerChamber.description}
                </p>
              )}
            </section>
            {fallbackOverview.upperChamber && (
              <section className="space-y-2 rounded-xl border border-card-border bg-card p-5">
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="text-body-lg font-semibold text-foreground">
                    {fallbackOverview.upperChamber.name}
                  </h2>
                  <span className="text-body-sm font-semibold tabular-nums text-muted">
                    {fallbackOverview.upperChamber.seats} seats
                  </span>
                </div>
                {fallbackOverview.upperChamber.description && (
                  <p className="text-body-sm leading-relaxed text-muted">
                    {fallbackOverview.upperChamber.description}
                  </p>
                )}
              </section>
            )}
          </div>
        )}
        {fallbackChambers.length > 0 && (
          <FallbackBillsSection countryId={countryId} chambers={fallbackChambers} />
        )}
      </div>
    </div>
  );
}
