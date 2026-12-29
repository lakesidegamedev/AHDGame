"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { useGameEvents } from "@/hooks/useGameEvents";
import { TreasuryMasthead, type BudgetLens } from "@/components/budget/treasury/TreasuryMasthead";
import { TreasurySettlement } from "@/components/budget/treasury/TreasurySettlement";
import { ServiceFunding } from "@/components/budget/treasury/ServiceFunding";
import { FiscalStatStrip } from "@/components/budget/treasury/FiscalStatStrip";
import { AdvisoryStrip } from "@/components/country/AdvisoryStrip";
import { WhyThisMoved, type DeltaReason } from "@/components/ui/WhyThisMoved";
import { buildBudgetAdvisories } from "./budgetAdvisories";
import { displayRevenueEntries } from "@/components/budget/treasury/displayRevenue";
import { explainSovereignRate } from "@/lib/budget/rules/sovereignRate";
import { SovereignRatePanel } from "@/components/budget/treasury/SovereignRatePanel";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { CardSkeleton, StatGridSkeleton, ListRowSkeleton } from "@/components/ui/loading-skeletons";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencyCodes";
import {
  ANNUAL_APPROPRIATION_REDUCTION_LABEL,
  ANNUAL_APPROPRIATION_REDUCTION_LINE,
  isAnnualAppropriationCountry,
} from "@/lib/budget/rules/annualAppropriations";
import { concentrationStatus } from "@/lib/nationalization/concentrationStatus";
import type { TreasuryIdentity } from "@/lib/constants/treasuryIdentity";
import { budgetUsdEquivalentFromRate } from "@/lib/currency/budgetUsdEquivalentFromRate";
import { currencySymbolSep } from "@/lib/currency/symbolSep";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import { resolveCountryDisplayCurrency } from "@/lib/currency/displayCurrency";
import { budgetApiUrl } from "@/lib/urls";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import { useBudgetCurrencyFormat } from "@/components/budget/useBudgetCurrencyFormat";
import { federalSurplus } from "@/lib/budget/federalSurplus";
import { resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import {
  sovereignInputsFromBudget,
  sovereignInputsFromFiscalClose,
} from "@/lib/budget/rules/sovereignInputs";
import {
  liftHousingFromCategories,
  SPENDING_AREA_LABELS,
  splitOtherByArea,
  type SpendingAreaId,
} from "@/lib/budget/rules/portfolioSpendingLines";
import {
  lawSpendingCategory,
  otherRevenueParts,
  otherSpendingParts,
} from "@/lib/budget/rules/otherLineBreakdown";
import {
  effectiveCapitalGainsRatePct,
  isUniversalTaxKey,
  nettedUniversalTaxRevenue,
  splitPersonalTaxBases,
  universalTaxDescription,
  universalTaxDisplayLabel,
  universalTaxProxyBase,
} from "@/lib/budget/rules/universalTaxes";
import {
  REVENUE_TO_TAX_BASE,
  humanizeKey,
  getNumericField,
  type SnapshotLaw,
  type DisplayEnactedLaw,
  type BudgetData,
} from "./BudgetPanels";

import type { BreakdownLine } from "@/components/budget/treasury/BudgetBreakdownPanel";
import type { COUNTRY_LABELS } from "./BudgetLabels";

const BudgetPanelLoading = () => <Skeleton className="h-40 w-full rounded-xl" />;

const FiscalFlow = dynamic(
  () => import("@/components/budget/treasury/FiscalFlow").then((m) => m.FiscalFlow),
  { ssr: false, loading: BudgetPanelLoading }
);

const BudgetBreakdownPanel = dynamic(
  () =>
    import("@/components/budget/treasury/BudgetBreakdownPanel").then((m) => m.BudgetBreakdownPanel),
  { loading: BudgetPanelLoading }
);

const DebtCreditPanel = dynamic(
  () => import("@/components/budget/treasury/DebtCreditPanel").then((m) => m.DebtCreditPanel),
  { loading: BudgetPanelLoading }
);

const DebtPathChart = dynamic(
  () => import("@/components/budget/treasury/DebtPathChart").then((m) => m.DebtPathChart),
  { ssr: false, loading: BudgetPanelLoading }
);

const EconomicIndicators = dynamic(
  () => import("@/components/budget/treasury/EconomicIndicators").then((m) => m.EconomicIndicators),
  { loading: BudgetPanelLoading }
);

const SovereignHealthPanel = dynamic(
  () =>
    import("@/components/budget/treasury/SovereignHealthPanel").then((m) => m.SovereignHealthPanel),
  { loading: BudgetPanelLoading }
);

const GrantsPanel = dynamic(
  () => import("@/components/budget/treasury/GrantsPanel").then((m) => m.GrantsPanel),
  { loading: BudgetPanelLoading }
);

const MinisterCallouts = dynamic(
  () => import("@/components/budget/treasury/MinisterCallouts").then((m) => m.MinisterCallouts),
  { loading: BudgetPanelLoading }
);

const FiscalMechanicsNote = dynamic(
  () =>
    import("@/components/budget/treasury/FiscalMechanicsNote").then((m) => m.FiscalMechanicsNote),
  { loading: BudgetPanelLoading }
);

const DefenseFundingNote = dynamic(
  () => import("@/components/budget/treasury/DefenseFundingNote").then((m) => m.DefenseFundingNote),
  { loading: BudgetPanelLoading }
);

const BudgetAuthoringPanel = dynamic(
  () => import("@/components/uk/budget/BudgetAuthoringPanel").then((m) => m.BudgetAuthoringPanel),
  { loading: BudgetPanelLoading }
);

const AnnualAppropriationsPanel = dynamic(
  () => import("./AnnualAppropriationsPanel").then((m) => m.AnnualAppropriationsPanel),
  { loading: BudgetPanelLoading }
);

const MaturityLadderPanel = dynamic(
  () =>
    import("@/components/budget/treasury/MaturityLadderPanel").then((m) => m.MaturityLadderPanel),
  { loading: BudgetPanelLoading }
);

const SovereignBuybackPanel = dynamic(
  () =>
    import("@/components/budget/treasury/SovereignBuybackPanel").then(
      (m) => m.SovereignBuybackPanel
    ),
  { loading: BudgetPanelLoading }
);

// Planned-economy metrics render only for command economies and sit below the
// fold, so the panel and its commodity/SOE tables load with the section.
const PlannedEconomyPanel = dynamic(
  () => import("@/components/economy/PlannedEconomyPanel").then((m) => m.PlannedEconomyPanel),
  { ssr: false }
);

const SECTOR_SUBSIDY_DESCRIPTION =
  "Cost of active sector and economy-wide subsidy policies: a share of the annual revenue of the company sectors that qualify, set to match the margin bonus those sectors receive. It prices qualifying company revenue, not the whole economy, so an economy-wide subsidy shows here as a modest line.";

export function NationalBudgetClient({
  countryId,
  labels,
  treasuryIdentity,
  executiveLabel,
  useVotingDocket = false,
}: {
  useVotingDocket?: boolean;
  countryId: CountryId;
  labels: (typeof COUNTRY_LABELS)[keyof typeof COUNTRY_LABELS];
  treasuryIdentity: TreasuryIdentity;
  executiveLabel: string;
}) {
  const tBreakdown = useTranslations("appropriations.budgetBreakdown");
  const { loaded: worldFlagsLoaded, preset } = useWorldFlags();

  const [data, setData] = useState<BudgetData | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedFY, setSelectedFY] = useState<number | null>(null);
  const [lens, setLens] = useState<BudgetLens>("public");
  const [compare, setCompare] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  useGameEvents(
    () => setReloadNonce((nonce) => nonce + 1),
    ["turn_complete", "market_tick"],
    selectedFY === null
  );

  useEffect(() => {
    let cancelled = false;
    const url = selectedFY
      ? `${budgetApiUrl(countryId)}?fiscalYear=${selectedFY}`
      : budgetApiUrl(countryId);
    fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!cancelled) setData(json);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [countryId, selectedFY, reloadNonce]);

  const nativeCurrencyCode =
    data?.budget.currencyCode ?? resolveCountryDisplayCurrency(countryId, preset);
  const fallbackPrefix = getCurrencyPrefix(countryId, data?.budget.currencyCode, preset);
  const budgetFmt = useBudgetCurrencyFormat(nativeCurrencyCode, fallbackPrefix);
  const moneyPrefix = budgetFmt.displaySymbol;
  const scaleMoney = (n: number) => budgetFmt.convertLocalToDisplay(n);
  const isStaleCountryBudget =
    data?.budget?.countryId != null && data.budget.countryId !== countryId;

  const formatMoney = useMemo(() => {
    const sep = currencySymbolSep(moneyPrefix);
    return (n: number) => {
      const converted = budgetFmt.convertLocalToDisplay(n);
      const sign = converted < 0 ? "-" : "";
      const abs = Math.abs(converted);
      const body =
        abs >= 1e12
          ? `${(abs / 1e12).toFixed(1)}T`
          : abs >= 1e9
            ? `${(abs / 1e9).toFixed(1)}B`
            : `${(abs / 1e6).toFixed(1)}M`;
      return `${sign}${moneyPrefix}${sep}${body}`;
    };
  }, [moneyPrefix, budgetFmt]);

  const formatUnitMoney = useMemo(() => {
    const sep = currencySymbolSep(moneyPrefix);
    return (n: number) => {
      const converted = budgetFmt.convertLocalToDisplay(n);
      return `${moneyPrefix}${sep}${converted.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
    };
  }, [moneyPrefix, budgetFmt]);

  if (loading || isStaleCountryBudget) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
          {/* Treasury masthead with identity band + fiscal stat strip */}
          <div className="overflow-hidden rounded-2xl border border-card-border bg-card shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="flex items-center gap-3">
                <Skeleton className="h-12 w-12 rounded-xl" />
                <div className="space-y-2">
                  <Skeleton className="h-6 w-56" />
                  <Skeleton className="h-3 w-36" />
                </div>
              </div>
              <div className="flex gap-2">
                <Skeleton className="h-8 w-24 rounded-lg" />
                <Skeleton className="h-8 w-20 rounded-lg" />
              </div>
            </div>
            <div className="flex items-center overflow-x-auto divide-x divide-card-border border-t border-card-border">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="flex min-w-max flex-col gap-1.5 px-5 py-3">
                  <Skeleton className="h-2.5 w-16" />
                  <Skeleton className="h-5 w-20" />
                </div>
              ))}
            </div>
          </div>

          {/* Fiscal flow */}
          <CardSkeleton className="min-h-[180px] space-y-4">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </CardSkeleton>

          {/* Revenue + spending breakdown panels */}
          <div id="budget-breakdown" className="scroll-mt-4 grid grid-cols-1 gap-6 xl:grid-cols-2">
            {[0, 1].map((i) => (
              <CardSkeleton key={i} className="min-h-[320px]">
                <Skeleton className="h-4 w-44 mb-4" />
                {Array.from({ length: 5 }).map((_, j) => (
                  <ListRowSkeleton key={j} lines={1} withBadge />
                ))}
              </CardSkeleton>
            ))}
          </div>

          {/* Debt & credit + economic indicators */}
          <div id="budget-debt" className="scroll-mt-4 grid gap-6 lg:grid-cols-2">
            {[0, 1].map((i) => (
              <CardSkeleton key={i} className="min-h-[220px]">
                <Skeleton className="h-4 w-40 mb-4" />
                <StatGridSkeleton cols={2} count={4} />
              </CardSkeleton>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
          <div className="rounded-xl border border-card-border bg-card p-8 text-center">
            <p className="mb-4 text-muted">Failed to load budget data. Please try again.</p>
            <Button
              variant="primary"
              onClick={() => {
                setLoading(true);
                setReloadNonce((n) => n + 1);
              }}
            >
              Retry
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const {
    budget,
    primeRate,
    turnsUntilFY,
    stateGrantBreakdown,
    enactedLaws,
    grantLabel,
    grantRecipientLabel,
  } = data;

  const describeLawCost = (law: DisplayEnactedLaw) => {
    if (law.annualCost != null) return formatMoney(law.annualCost);
    // New-generation catalog laws price through costModelV2 (routed first,
    // like the cost engine). Without this branch every catalog law falls
    // through to the misleading "No direct fiscal delta" fallback.
    if (law.costModelV2) {
      const parts: string[] = [];
      if (law.costModelV2.gdpCostFraction) {
        parts.push(`${(law.costModelV2.gdpCostFraction * 100).toFixed(2)}% of GDP`);
      }
      if (law.costModelV2.incomeCostFraction) {
        parts.push(
          `${(law.costModelV2.incomeCostFraction * 100).toFixed(2)}% of avg income/person`
        );
      }
      if (law.costModelV2.gdpRevenueFraction) {
        parts.push(`+${(law.costModelV2.gdpRevenueFraction * 100).toFixed(2)}% of GDP revenue`);
      }
      // Level 0 (repealed) carries an empty model, so fall through to the
      // no-delta label, which is accurate there.
      if (parts.length > 0) return parts.join(" · ");
    }
    if (law.gdpPerCapitaMultiplier !== undefined) {
      return `${(law.gdpPerCapitaMultiplier * 100).toFixed(2)}% of GDP`;
    }
    if (law.annualCostPerCapita !== undefined) {
      return `${formatUnitMoney(law.annualCostPerCapita)}/person`;
    }
    if (law.annualCostUsd !== undefined) {
      return formatMoney(law.annualCostUsd);
    }
    if (law.budgetCost !== 0) {
      return `${law.budgetCost.toFixed(1)}% of budget`;
    }
    return "No direct fiscal delta";
  };

  const formatLawCost = (law: DisplayEnactedLaw | SnapshotLaw): string =>
    "costModel" in law ? law.costModel : describeLawCost(law as DisplayEnactedLaw);

  // Structured revenue lines for the expandable breakdown panel (rate + base).
  const revenueLines: BreakdownLine[] = displayRevenueEntries(budget.revenue)
    .filter(([, value]) => value > 0)
    .map(([key, value]) => {
      const universalKey = isUniversalTaxKey(key) ? key : null;
      let taxRate = getNumericField(budget.taxRates, key);
      if (key === "capitalGainsTax" && taxRate === undefined && budget.taxRates) {
        taxRate = effectiveCapitalGainsRatePct(
          budget.taxBases?.taxableIncome ?? (budget.gdp ?? 0) * 0.35,
          budget.taxRates,
          budget.incomeTaxShares
        );
      }
      const taxBaseField = REVENUE_TO_TAX_BASE[key];
      const rawTaxBase =
        taxBaseField && budget.taxBases ? Reflect.get(budget.taxBases, taxBaseField) : undefined;
      const storedTaxBase = typeof rawTaxBase === "number" ? rawTaxBase : undefined;
      let taxBase = storedTaxBase ?? (taxRate && taxRate > 0 ? value / (taxRate / 100) : 0);
      if (key === "capitalGainsTax" && budget.taxRates?.capitalGainsTax === undefined) {
        taxBase = splitPersonalTaxBases(
          budget.taxBases?.taxableIncome ?? (budget.gdp ?? 0) * 0.35,
          budget.incomeTaxShares
        ).totalCapitalGainsBase;
      } else if (universalKey) {
        taxBase = universalTaxProxyBase(universalKey, budget.gdp ?? 0, countryId, taxRate);
      }

      const hasBase =
        (labels.taxBaseLabels[key as keyof typeof labels.taxBaseLabels] != null ||
          key === "capitalGainsTax" ||
          universalKey !== null) &&
        taxRate !== undefined;
      const label =
        labels.revenueLabels[key as keyof typeof labels.revenueLabels] ??
        (key === "capitalGainsTax"
          ? tBreakdown("capitalGainsTax")
          : universalKey
            ? universalTaxDisplayLabel(countryId, universalKey)
            : humanizeKey(key));
      const description =
        labels.revenueDescriptions[key as keyof typeof labels.revenueDescriptions] ??
        (key === "capitalGainsTax"
          ? tBreakdown("capitalGainsDescription")
          : universalKey
            ? universalTaxDescription(universalKey)
            : `${label} receipts.`);

      // Show real corporations/banks vs background economy split on universal taxes.
      let universalParts: { label: string; amount: number; note?: string }[] | undefined;
      if (universalKey && taxRate && taxRate > 0) {
        const corpBucket = budget.universalTaxReceiptsLocal?.[universalKey];
        const charterBucket =
          universalKey === "bankLevy" ? budget.bankLevyCharterReceiptsLocal : undefined;
        const realReceipts =
          ((corpBucket?.receiptsLocal ?? 0) + (charterBucket?.receiptsLocal ?? 0)) * TURNS_PER_YEAR;
        const coveredBase =
          ((corpBucket?.coveredBaseLocal ?? 0) + (charterBucket?.coveredBaseLocal ?? 0)) *
          TURNS_PER_YEAR;
        if (realReceipts > 0 || coveredBase > 0) {
          const netted = nettedUniversalTaxRevenue({
            proxyBaseLocal: taxBase,
            ratePct: taxRate,
            annualizedRealReceiptsLocal: realReceipts,
            annualizedCoveredBaseLocal: coveredBase,
          });
          const scale = netted.totalReceiptsLocal > 0 ? value / netted.totalReceiptsLocal : 1;
          universalParts = [
            {
              label:
                universalKey === "bankLevy"
                  ? tBreakdown("banksAndFinancialCorps")
                  : tBreakdown("activeCorpsRealEconomy"),
              amount: netted.realReceiptsLocal * scale,
              note:
                universalKey === "carbonTax"
                  ? tBreakdown("carbonMethodAdjustedNote")
                  : tBreakdown("collectedFromCorpCashNote"),
            },
            {
              label: tBreakdown("backgroundEconomyNetted"),
              amount: netted.backgroundReceiptsLocal * scale,
              note: tBreakdown("residualGdpBaseNote"),
            },
          ];
        }
      }

      return {
        id: key,
        label,
        description,
        amount: value,
        rate: taxRate ?? null,
        base: hasBase ? taxBase : null,
        ...(key === "other"
          ? { parts: otherRevenueParts({ total: value }) }
          : universalParts
            ? { parts: universalParts }
            : {}),
      };
    });

  // Statutory tax laws govern revenue, not spending: the API enriches each with
  // `revenueTaxType` (the FederalTaxRates key it sets). File them under the
  // matching revenue line as "Governing statutes" (rate already shown above).
  for (const law of enactedLaws) {
    const revenueTaxType = (law as { revenueTaxType?: string }).revenueTaxType;
    if (!revenueTaxType) continue;
    const line = revenueLines.find((l) => l.id === revenueTaxType);
    if (line) (line.laws ??= []).push({ title: law.title, cost: "", year: law.enactedYear });
  }

  // Structured spending lines (laws / grants / debt-service), plus the synthetic
  // grants + debt-service lines. "tax" is a revenue concept, not an expenditure.
  // skip it (statutory tax laws bucket a ¥0 entry there; they live on revenue).
  // Environment, justice and housing laws book into "other"; lift them into their
  // own lines from their real law costs. Live budgets only: a historical snapshot
  // stores no per-law amounts.
  const otherSplit = data.isSnapshot
    ? null
    : splitOtherByArea(
        budget.spending.byCategory.other ?? 0,
        (enactedLaws as (DisplayEnactedLaw & { spendingArea?: SpendingAreaId })[])
          .filter((law) => !law.isGrant && lawSpendingCategory(law.budgetCategory) === "other")
          .map((law) => ({ law, area: law.spendingArea, amount: law.annualCost }))
      );
  // Housing laws booked under another stored category (public housing books as
  // infrastructure in some countries) are lifted out of that category's line.
  const housingElsewhere = data.isSnapshot
    ? null
    : liftHousingFromCategories(
        budget.spending.byCategory as Record<string, number>,
        (enactedLaws as (DisplayEnactedLaw & { spendingArea?: SpendingAreaId })[])
          .filter(
            (law) =>
              !law.isGrant &&
              law.spendingArea === "housing" &&
              lawSpendingCategory(law.budgetCategory) !== "other"
          )
          .map((law) => ({
            law,
            category: lawSpendingCategory(law.budgetCategory),
            amount: law.annualCost,
          }))
      );
  const liftedHousingLaws = new Set<unknown>(housingElsewhere?.laws ?? []);
  const areaLines: BreakdownLine[] = (otherSplit?.lines ?? []).map((line) => ({
    id: `area-${line.id}`,
    label: line.label,
    description: line.description,
    amount: line.amount,
    laws: line.laws.map((law) => ({
      title: law.title,
      cost: formatLawCost(law),
      year: law.enactedYear,
    })),
  }));
  if (housingElsewhere && housingElsewhere.total > 0) {
    const lifted = {
      amount: housingElsewhere.total,
      laws: housingElsewhere.laws.map((law) => ({
        title: law.title,
        cost: formatLawCost(law),
        year: law.enactedYear,
      })),
    };
    const existing = areaLines.find((line) => line.id === "area-housing");
    if (existing) {
      existing.amount += lifted.amount;
      existing.laws = [...(existing.laws ?? []), ...lifted.laws];
    } else {
      areaLines.push({
        id: "area-housing",
        label: SPENDING_AREA_LABELS.housing.label,
        description: SPENDING_AREA_LABELS.housing.description,
        amount: lifted.amount,
        laws: lifted.laws,
      });
    }
    areaLines.sort((a, b) => b.amount - a.amount);
  }
  const otherRemainderLaws = otherSplit?.remainderLaws ?? null;

  const spendingLines: BreakdownLine[] = [
    ...Object.entries(budget.spending.byCategory)
      .filter(([key]) => key !== "tax")
      .map(([key, value]) => {
        if (key === ANNUAL_APPROPRIATION_REDUCTION_LINE) {
          return {
            id: key,
            label: ANNUAL_APPROPRIATION_REDUCTION_LABEL,
            description: "Annual discretionary requests above the enacted limits.",
            amount: value,
            adjustment: true,
          };
        }
        const lineValue =
          key === "other" && otherSplit
            ? otherSplit.remainderTotal
            : Math.max(0, value - (housingElsewhere?.amountByCategory[key] ?? 0));
        const label =
          labels.spendingLabels[key as keyof typeof labels.spendingLabels] ?? humanizeKey(key);
        return {
          id: key,
          label,
          description:
            key === "sectorSubsidies"
              ? SECTOR_SUBSIDY_DESCRIPTION
              : (labels.spendingDescriptions[key as keyof typeof labels.spendingDescriptions] ??
                `${label} spending.`),
          amount: lineValue,
          // An uncategorised law books into "other" (spending.ts), so it is
          // listed there too rather than under no line at all.
          laws: enactedLaws
            .filter((law) => lawSpendingCategory(law.budgetCategory) === key)
            .filter((law) => !liftedHousingLaws.has(law))
            .filter(
              (law) =>
                key !== "other" ||
                !otherRemainderLaws ||
                (otherRemainderLaws as unknown[]).includes(law)
            )
            .map((law) => ({ title: law.title, cost: formatLawCost(law), year: law.enactedYear })),
          // Live laws carry their annual cost, so the Other line can be added
          // up; a historical snapshot stores only cost descriptions, so a past
          // year lists its laws without amounts. Deliberate: Other Revenue's
          // one described part needs no amounts, so it shows in both views.
          ...(key === "other" && !(data.isSnapshot ?? false)
            ? {
                parts: otherSpendingParts({
                  total: lineValue,
                  laws: (enactedLaws as DisplayEnactedLaw[])
                    .filter(
                      (law) =>
                        !law.isGrant &&
                        lawSpendingCategory(law.budgetCategory) === key &&
                        (!otherRemainderLaws || (otherRemainderLaws as unknown[]).includes(law))
                    )
                    .map((law) => ({ title: law.title, amount: law.annualCost })),
                }),
              }
            : {}),
        };
      }),
    ...areaLines,
    {
      id: "stateGrants",
      label: grantLabel,
      description: labels.grantDescription,
      amount: budget.spending.stateGrants,
      grants: stateGrantBreakdown.map((g) => ({
        id: g.stateId,
        name: g.stateName,
        amount: g.federalGrants,
      })),
    },
    {
      id: "debtInterest",
      label: labels.debtServiceLabel,
      description: labels.debtServiceDescription,
      amount: budget.spending.debtInterest,
      isDebt: true,
    },
  ];

  // State Enterprises line: the National Corporations' net per-turn result, in
  // local currency. Positive ⇒ a Revenue Sources line; a loss ⇒ an Expenditure
  // line. Per-turn (excluded from the annual bar) since SOEs settle each turn.
  const soeNet = Math.round(data.stateEnterpriseNet ?? 0);
  const soeConcentration = concentrationStatus(data.stateOwnershipConcentration ?? 0);
  const soeConcentrationNote =
    soeConcentration.tier === "none"
      ? ""
      : ` State ownership: ${Math.round(data.stateOwnershipConcentration ?? 0)}% of national corporate revenue (${soeConcentration.label}).`;
  const soeLine = (amount: number): BreakdownLine => ({
    id: "stateEnterprises",
    label: "State enterprises",
    description:
      "Net per-turn operating result of this country's National Corporations. Surpluses are remitted as profit and losses are backed by the treasury." +
      soeConcentrationNote,
    amount,
    perTurn: true,
    soeLink: true,
  });
  const unionNet = Math.round(data.federalUnionBudget?.perTurn ?? 0);
  const unionLine: BreakdownLine = {
    id: "federalUnionBudget",
    label: "Federal union budget",
    description:
      `The ${data.federalUnionBudget?.bloc === "eastern" ? "Socialist Commonwealth" : "European federation"} collects 1% of each member's economy a year and shares it out by population. ` +
      "This is the difference, moved directly through the treasury each turn and not included in annual totals.",
    amount: Math.abs(unionNet),
    perTurn: true,
  };
  const revenueLinesFinal = [
    ...revenueLines,
    ...(soeNet > 0 ? [soeLine(soeNet)] : []),
    ...(unionNet > 0 ? [unionLine] : []),
  ];
  const organizationContributionPerTurn = Math.round(data.organizationContributions?.perTurn ?? 0);
  const organizationNames = [
    ...new Set(
      data.organizationContributions?.lines.map(
        (line) => line.organizationName ?? line.organizationId.replaceAll("_", " ")
      )
    ),
  ].join(", ");
  const organizationKinds = [
    ...new Set(data.organizationContributions?.lines.map((line) => line.kind)),
  ].join(" and ");
  const organizationContributionLine: BreakdownLine = {
    id: "internationalOrganizations",
    label: "International organizations",
    description:
      `Recurring ${organizationKinds || "dues or tribute"}${organizationNames ? ` from ${organizationNames}` : ""}. ` +
      "Charged directly to the treasury and not included in annual spending.",
    amount: organizationContributionPerTurn,
    perTurn: true,
  };
  const spendingLinesFinal = [
    ...(soeNet < 0 ? [soeLine(Math.abs(soeNet))] : []),
    ...(organizationContributionPerTurn > 0 ? [organizationContributionLine] : []),
    ...(unionNet < 0 ? [unionLine] : []),
    ...spendingLines,
  ];

  const fyHistory = data.fyHistory ?? [];
  const fyMin = fyHistory.length > 0 ? fyHistory[0].fy : budget.fiscalYear;
  const fyMax = fyHistory.length > 0 ? fyHistory[fyHistory.length - 1].fy : budget.fiscalYear;
  const isLive = !(data.isSnapshot ?? false);
  const prevFyPoint = fyHistory.find((p) => p.fy === budget.fiscalYear - 1) ?? null;
  // One derivation for the rate card, the debt path and the economy payload, on
  // the bases the fiscal-year rollover prices.
  const sovereignInputs = sovereignInputsFromBudget(budget);
  const sovereignRate = explainSovereignRate(sovereignInputs);
  const treasuryBalance = data.treasuryReserve ?? -(budget.debt?.principal ?? 0);
  // The `??` is load-bearing. `loadFederalBudgetDetail`'s historical-FY branch
  // returns early and never sets `liveGdpUnits`, so a snapshot view falls back
  // to that snapshot's own gdp rather than showing today's live figure. Do not
  // "simplify" this to `data.liveGdpUnits`.
  const displayGdp = data.liveGdpUnits ?? budget.gdp;
  // The minister lens is gated: a non-minister viewer (or a historical snapshot,
  // which never authorizes it) is always forced back to the Public lens. Derived
  // rather than reset via effect so toggling stays a pure render.
  const effectiveLens: BudgetLens = (data.isFinanceMinister ?? false) ? lens : "public";
  const budgetAdvisories = buildBudgetAdvisories({
    countryId,
    isLive,
    isFinanceMinister: effectiveLens === "minister",
    useVotingDocket,
    revenueTotal: budget.revenue.total,
    spendingTotal: budget.spending.total,
    ratioGdp: resolveRatioGdp(budget),
    debtPrincipal: budget.debt.principal,
    debtCeiling: budget.debt.ceiling,
    ceilingLabel: labels.ceilingLabel,
    treasuryCashLedgerEnabled: isLive && data.treasuryCashLedgerEnabled === true,
    treasuryCashLocal: budget.treasuryCashLocal ?? 0,
  });

  const prevFyDisplayPoint = prevFyPoint
    ? {
        ...prevFyPoint,
        revenue: scaleMoney(prevFyPoint.revenue),
        spending: scaleMoney(prevFyPoint.spending),
        gdp: scaleMoney(prevFyPoint.gdp),
      }
    : null;
  const scaledRevenueLines = revenueLines.map((line) => ({
    ...line,
    amount: scaleMoney(line.amount),
  }));
  const scaledSpendingLines = spendingLines.map((line) => ({
    ...line,
    amount: scaleMoney(line.amount),
  }));
  const scaledRevenueLinesFinal: BreakdownLine[] = revenueLinesFinal.map((line) => ({
    ...line,
    amount: scaleMoney(line.amount),
    ...(line.base != null ? { base: scaleMoney(line.base) } : {}),
    ...(line.parts
      ? { parts: line.parts.map((part) => ({ ...part, amount: scaleMoney(part.amount) })) }
      : {}),
  }));
  const scaledSpendingLinesFinal: BreakdownLine[] = spendingLinesFinal.map((line) => ({
    ...line,
    amount: scaleMoney(line.amount),
    ...(line.base != null ? { base: scaleMoney(line.base) } : {}),
    ...(line.parts
      ? { parts: line.parts.map((part) => ({ ...part, amount: scaleMoney(part.amount) })) }
      : {}),
    ...(line.grants
      ? { grants: line.grants.map((grant) => ({ ...grant, amount: scaleMoney(grant.amount) })) }
      : {}),
  }));
  const scaledLastSettlement = data.lastSettlement
    ? {
        ...data.lastSettlement,
        ...(data.lastSettlement.previousClosing != null
          ? { previousClosing: scaleMoney(data.lastSettlement.previousClosing) }
          : {}),
        opening: scaleMoney(data.lastSettlement.opening),
        revenue: scaleMoney(data.lastSettlement.revenue),
        authorityPaid: scaleMoney(data.lastSettlement.authorityPaid),
        bondNet: scaleMoney(data.lastSettlement.bondNet),
        financing: scaleMoney(data.lastSettlement.financing),
        closing: scaleMoney(data.lastSettlement.closing),
      }
    : null;
  const scaledDefenseFunding = data.defenseFunding
    ? {
        ...data.defenseFunding,
        lineAnnual: scaleMoney(data.defenseFunding.lineAnnual),
        accrualPerTurn: scaleMoney(data.defenseFunding.accrualPerTurn),
        upkeepPerTurn: scaleMoney(data.defenseFunding.upkeepPerTurn),
        shortfallPerTurn: scaleMoney(data.defenseFunding.shortfallPerTurn),
        treasuryDrawPerTurn: scaleMoney(data.defenseFunding.treasuryDrawPerTurn),
        potChangePerTurn: scaleMoney(data.defenseFunding.potChangePerTurn),
        potBalance:
          data.defenseFunding.potBalance != null
            ? scaleMoney(data.defenseFunding.potBalance)
            : null,
      }
    : null;
  const scaledOrganizationContributions = data.organizationContributions
    ? {
        ...data.organizationContributions,
        perTurn: scaleMoney(data.organizationContributions.perTurn),
        lines: data.organizationContributions.lines.map((line) => ({
          ...line,
          perTurn: scaleMoney(line.perTurn),
        })),
      }
    : null;
  const scaledMaturityLadder = data.maturityLadder
    ? {
        ...data.maturityLadder,
        totalPrincipal: scaleMoney(data.maturityLadder.totalPrincipal),
        beyondPrincipal: scaleMoney(data.maturityLadder.beyondPrincipal),
        totalCouponCost: scaleMoney(data.maturityLadder.totalCouponCost),
        years: data.maturityLadder.years.map((year) => ({
          ...year,
          principal: scaleMoney(year.principal),
          couponCost: scaleMoney(year.couponCost),
        })),
      }
    : null;
  const scaledSovereign = data.sovereign
    ? {
        ...data.sovereign,
        ...(data.sovereign.ceilingHeadroom != null
          ? { ceilingHeadroom: scaleMoney(data.sovereign.ceilingHeadroom) }
          : {}),
      }
    : null;

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        <TreasuryMasthead
          countryId={countryId}
          identity={treasuryIdentity}
          executiveLabel={executiveLabel}
          fiscalYear={budget.fiscalYear}
          fyMin={fyMin}
          fyMax={fyMax}
          setFy={(fy) => setSelectedFY(fy >= fyMax ? null : fy)}
          isLive={isLive}
          turnsUntilFY={turnsUntilFY}
          lens={effectiveLens}
          setLens={setLens}
          isFinanceMinister={data.isFinanceMinister ?? false}
          compare={compare}
          setCompare={setCompare}
          hasPrevFy={prevFyPoint != null}
          statStrip={
            <FiscalStatStrip
              sym={moneyPrefix}
              revenue={scaleMoney(budget.revenue.total)}
              spending={scaleMoney(budget.spending.total)}
              gdp={scaleMoney(displayGdp)}
              ratioGdp={scaleMoney(resolveRatioGdp(budget))}
              gdpGrowth={budget.economicFactors.gdpGrowth}
              debtToGdp={budget.debtToGdpRatio}
              debtPrincipal={scaleMoney(budget.debt.principal)}
              rating={budget.creditRating}
              treasuryReserve={scaleMoney(treasuryBalance)}
              treasuryCashLedgerEnabled={isLive && data.treasuryCashLedgerEnabled === true}
              treasuryCashLocal={scaleMoney(budget.treasuryCashLocal ?? 0)}
              bankClaimsDueLocal={scaleMoney(
                (budget.bankSovereignClaims ?? []).reduce(
                  (sum, claim) => sum + claim.amountLocal,
                  0
                )
              )}
              compare={compare}
              prev={prevFyDisplayPoint}
              toUsd={
                worldFlagsLoaded &&
                budgetFmt.displayCode !== "USD" &&
                budgetFmt.displaySymbol !== "$"
                  ? (n) =>
                      budgetUsdEquivalentFromRate(
                        budgetFmt.scaleFactor > 0 ? n / budgetFmt.scaleFactor : n,
                        data?.usdExchangeRate
                      )
                  : undefined
              }
            />
          }
        />

        <nav
          aria-label="Budget sections"
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-card-border pb-2.5 text-body-sm"
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted">
            <a href="#budget-breakdown" className="hover:text-foreground">
              Revenue &amp; spending
            </a>
            <a href="#budget-debt" className="hover:text-foreground">
              Debt &amp; credit
            </a>
            <a href="#budget-projections" className="hover:text-foreground">
              Projections
            </a>
            {isLive &&
              ((!useVotingDocket && countryId === ("UK" as CountryId)) ||
                isAnnualAppropriationCountry(countryId)) && (
                <a href="#budget-authoring" className="hover:text-foreground">
                  Authoring
                </a>
              )}
          </div>
          <Link href="/frontier-races" className="font-medium text-primary hover:underline">
            Frontier programme races →
          </Link>
        </nav>

        <AdvisoryStrip
          items={budgetAdvisories}
          title="Fiscal signals"
          subtitle="Detected from live treasury state — optional if running deliberate policy"
        />

        {(() => {
          const gdpBase = Math.max(resolveRatioGdp(budget), 1);
          const toGdpPct = (amount: number) => Math.round((amount / gdpBase) * 1000) / 10;
          const balance = budget.revenue.total - budget.spending.total;
          const topRev = [...revenueLines].sort((a, b) => b.amount - a.amount)[0];
          const topSpend = [...spendingLines].sort((a, b) => b.amount - a.amount)[0];
          const debtInterest = budget.spending.debtInterest ?? 0;
          const fiscalReasons: DeltaReason[] = [
            ...(topRev
              ? [
                  {
                    label: topRev.label,
                    delta: toGdpPct(topRev.amount),
                    detail: `Largest revenue line (${formatMoney(topRev.amount)}).`,
                  },
                ]
              : []),
            ...(topSpend
              ? [
                  {
                    label: topSpend.label,
                    delta: -toGdpPct(topSpend.amount),
                    detail: `Largest spending line (${formatMoney(topSpend.amount)}).`,
                  },
                ]
              : []),
            ...(debtInterest > 0
              ? [
                  {
                    label: "Debt interest",
                    delta: -toGdpPct(debtInterest),
                    detail: `Annual interest paid on government debt (${formatMoney(debtInterest)}).`,
                  },
                ]
              : []),
            ...(data.stateEnterpriseNet != null && data.stateEnterpriseNet !== 0
              ? [
                  {
                    label: "State-owned companies",
                    delta: toGdpPct(data.stateEnterpriseNet * TURNS_PER_YEAR),
                    detail: "Annualized profit or loss from state enterprises.",
                  },
                ]
              : []),
          ];
          return fiscalReasons.length > 0 ? (
            <WhyThisMoved
              title="Why the budget balance moved"
              summary="Biggest revenue and spending drivers as a share of GDP."
              totalDelta={toGdpPct(balance)}
              unit="% GDP"
              reasons={fiscalReasons}
            />
          ) : null;
        })()}

        {isLive && scaledLastSettlement && budget.treasuryCashLocal != null && (
          <TreasurySettlement
            receipt={scaledLastSettlement}
            cash={scaleMoney(budget.treasuryCashLocal)}
            sym={moneyPrefix}
          />
        )}

        {isLive && data.serviceFunding && (
          <ServiceFunding
            funding={data.serviceFunding}
            sym={moneyPrefix}
            label={(key) =>
              labels.spendingLabels[key as keyof typeof labels.spendingLabels] ?? humanizeKey(key)
            }
          />
        )}

        <details className="rounded-xl border border-card-border bg-card">
          <summary className="cursor-pointer px-4 py-2.5 text-body-sm font-medium text-muted hover:text-foreground">
            Fiscal mechanics{isLive && data.defenseFunding ? " & defense funding notes" : " notes"}
          </summary>
          <div className="space-y-4 border-t border-card-border/70 p-4">
            <FiscalMechanicsNote
              sym={moneyPrefix}
              debtPrincipal={scaleMoney(budget.debt.principal)}
              rawGdp={scaleMoney(budget.gdp)}
              smoothedGdp={budget.gdpSmoothed != null ? scaleMoney(budget.gdpSmoothed) : undefined}
              revenue={scaleMoney(budget.revenue.total)}
              spending={scaleMoney(budget.spending.total)}
              debtInterest={scaleMoney(budget.spending.debtInterest ?? 0)}
            />

            {isLive && scaledDefenseFunding ? (
              <DefenseFundingNote
                sym={moneyPrefix}
                funding={scaledDefenseFunding}
                soeNetPerTurn={
                  data.stateEnterpriseNet != null ? scaleMoney(data.stateEnterpriseNet) : null
                }
                organizationContributions={scaledOrganizationContributions}
                budgetBalancePerTurn={scaleMoney(
                  (budget.revenue.total - budget.spending.total) / TURNS_PER_YEAR
                )}
              />
            ) : null}
          </div>
        </details>

        <div id="budget-authoring" className="scroll-mt-4 space-y-6">
          {isLive && !useVotingDocket && countryId === ("UK" as CountryId) ? (
            <BudgetAuthoringPanel countryCode="uk" />
          ) : null}
          {isLive && isAnnualAppropriationCountry(countryId) ? (
            <AnnualAppropriationsPanel
              readOnly={useVotingDocket}
              key={countryId}
              countryId={countryId}
              reloadNonce={reloadNonce}
              formatMoney={formatUnitMoney}
              currencyCode={COUNTRY_CURRENCY_MAP[countryId]}
              fiscalBaseline={{
                gdp: resolveRatioGdp(budget),
                annualRevenue: budget.revenue.total,
                annualSpending: budget.spending.total,
                debtPrincipal: budget.debt.principal,
                debtCeiling: budget.debt.ceiling,
              }}
            />
          ) : null}
        </div>

        {!isLive && (
          <div className="flex items-center gap-2.5 rounded-xl border border-warning/30 bg-warning/[0.06] px-4 py-3">
            <svg
              className="h-4 w-4 shrink-0 text-warning"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden
            >
              <path
                fillRule="evenodd"
                d="M10 18a8 8 0 100-16 8 8 0 000 16zM9 9a1 1 0 012 0v3a1 1 0 11-2 0V9zm1-4a1 1 0 100 2 1 1 0 000-2z"
                clipRule="evenodd"
              />
            </svg>
            <div className="text-body-sm text-foreground/85">
              Viewing the <span className="font-semibold text-warning">FY{budget.fiscalYear}</span>{" "}
              historical snapshot.
            </div>
          </div>
        )}

        {effectiveLens === "minister" && (
          <MinisterCallouts
            inputs={{
              sym: moneyPrefix,
              revenueTotal: scaleMoney(budget.revenue.total),
              spendingTotal: scaleMoney(budget.spending.total),
              // Ratio basis, not the display level: these flags compare against
              // deficit and debt thresholds, so they must sit on the same
              // denominator as the stored `debtToGdpRatio` in the strip above.
              gdp: scaleMoney(resolveRatioGdp(budget)),
              debtPrincipal: scaleMoney(budget.debt.principal),
              debtCeiling: scaleMoney(budget.debt.ceiling),
              ceilingLabel: labels.ceilingLabel,
              gdpGrowth: budget.economicFactors.gdpGrowth,
              inflationRate: budget.economicFactors.inflationRate ?? 0,
            }}
            subtitle={labels.subtitle}
            fiscalYear={budget.fiscalYear}
          />
        )}

        <FiscalFlow
          revenue={scaledRevenueLines.map((r) => ({ label: r.label, value: r.amount }))}
          spending={scaledSpendingLines.map((r) => ({ label: r.label, value: r.amount }))}
          revenueTotal={scaleMoney(budget.revenue.total)}
          spendingTotal={scaleMoney(budget.spending.total)}
          sym={moneyPrefix}
          fiscalYear={budget.fiscalYear}
          accent={treasuryIdentity.accent}
        />

        <div id="budget-breakdown" className="scroll-mt-4 grid grid-cols-1 gap-6 xl:grid-cols-2">
          <BudgetBreakdownPanel
            kind="revenue"
            title={labels.revenueTitle}
            lines={scaledRevenueLinesFinal}
            total={scaleMoney(budget.revenue.total)}
            sym={moneyPrefix}
            countryCode={countryId}
            grantRecipientLabel={grantRecipientLabel}
          />
          <BudgetBreakdownPanel
            kind="spending"
            title={labels.spendingTitle}
            lines={scaledSpendingLinesFinal}
            total={scaleMoney(budget.spending.total)}
            sym={moneyPrefix}
            countryCode={countryId}
            grantRecipientLabel={grantRecipientLabel}
          />
        </div>

        <div id="budget-debt" className="scroll-mt-4 grid gap-6 lg:grid-cols-2">
          <DebtCreditPanel
            sym={moneyPrefix}
            principal={scaleMoney(budget.debt.principal)}
            interestRate={sovereignRate.effectiveRate}
            bookedRate={budget.debt.interestRate}
            debtInterest={scaleMoney(budget.spending.debtInterest)}
            ceiling={scaleMoney(budget.debt.ceiling)}
            ceilingLabel={labels.ceilingLabel}
            debtToGdp={budget.debtToGdpRatio}
            ratioGdp={scaleMoney(resolveRatioGdp(budget))}
            rating={budget.creditRating}
            trend={fyHistory.map((p) => p.debtToGdp * 100)}
            trendRange={
              fyHistory.length > 1
                ? `FY${fyHistory[0].fy} to FY${fyHistory[fyHistory.length - 1].fy}`
                : ""
            }
            compare={compare}
            prevDebtToGdp={prevFyPoint?.debtToGdp ?? null}
          />
          <EconomicIndicators
            countryId={countryId}
            inflationRate={budget.economicFactors.inflationRate ?? 0}
            gdpGrowth={budget.economicFactors.gdpGrowth}
            wageGrowth={budget.economicFactors.wageGrowth}
            primeRate={primeRate}
            deficitToGdp={
              resolveRatioGdp(budget) > 0
                ? (federalSurplus(budget) / resolveRatioGdp(budget)) * 100
                : 0
            }
          />
        </div>

        <SovereignRatePanel
          current={sovereignInputs}
          previous={sovereignInputsFromFiscalClose(prevFyPoint)}
        />

        <div id="budget-projections" className="scroll-mt-4 space-y-6">
          {isLive && (
            <SovereignBuybackPanel
              countryId={countryId}
              sym={moneyPrefix}
              scaleFactor={budgetFmt.scaleFactor}
              reloadNonce={reloadNonce}
              onBuybackComplete={() => setReloadNonce((n) => n + 1)}
            />
          )}

          {scaledMaturityLadder && scaledMaturityLadder.totalPrincipal > 0 && (
            <MaturityLadderPanel ladder={scaledMaturityLadder} sym={moneyPrefix} />
          )}

          {resolveRatioGdp(budget) > 0 && (
            <DebtPathChart
              inputs={sovereignInputs}
              countryId={countryId}
              debtPrincipal={budget.debt.principal}
              gdp={resolveRatioGdp(budget)}
              storedCeiling={budget.debt.ceiling}
              fiscalYear={budget.fiscalYear}
            />
          )}
        </div>

        <PlannedEconomyPanel
          countryId={countryId}
          currentYear={data.currentYear}
          commandEconomyEnabled={data.commandEconomyEnabled}
          factors={budget.economicFactors}
        />

        <div id="budget-debt" className="scroll-mt-4 grid gap-6 lg:grid-cols-2">
          {isLive && scaledSovereign && (
            <SovereignHealthPanel sym={moneyPrefix} sovereign={scaledSovereign} />
          )}
          <GrantsPanel
            title={grantLabel}
            recipientLabel={grantRecipientLabel}
            grants={stateGrantBreakdown.map((g) => ({
              id: g.stateId,
              name: g.stateName,
              amount: scaleMoney(g.federalGrants),
            }))}
            total={scaleMoney(budget.spending.stateGrants)}
            sym={moneyPrefix}
          />
        </div>
      </div>
    </div>
  );
}
