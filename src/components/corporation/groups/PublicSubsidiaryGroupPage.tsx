"use client";
import Link from "next/link";
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { useCurrency } from "@/contexts/CurrencyContext";
import { formatCount } from "@/lib/ui/numbers";
import type { PublicSubsidiaryGroup } from "@/lib/corporations/groups/rules/publicListing";
import { useMarketJson } from "@/components/market/useMarketJson";
import { PanelState } from "@/components/market/marketUi";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { CorpLedgerProvider } from "../ledger/LedgerContext";
import { FiguresGrid, type FigureCell } from "../ledger/FiguresGrid";
import { NoticeStrip } from "../ledger/NoticeStrip";
import { DenseSection, TableScroll, Td, Th } from "../dense/DenseKit";
import { CorporationLogo } from "../CorporationLogo";
import { SubsidiaryGroupPage } from "./SubsidiaryGroupPage";

export function PublicSubsidiaryGroupPage({ corpId }: { corpId: string }) {
  const t = useTranslations("corporations.marketGroups");
  const { formatAmount } = useCurrency();
  const { data, loading, error } = useMarketJson<{
    group: PublicSubsidiaryGroup;
    canViewManagement: boolean;
  }>(`/api/corporations/${corpId}/group/overview`);
  const group = data?.group;
  const childCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const member of group?.members ?? []) {
      if (member.formalized && member.parentId)
        counts.set(member.parentId, (counts.get(member.parentId) ?? 0) + 1);
    }
    return counts;
  }, [group]);

  if (data?.canViewManagement) return <SubsidiaryGroupPage corpId={data.group.pathId} />;

  const figureCells: FigureCell[] = group
    ? [
        {
          key: "equityValueAnchor",
          label: t("equityValueAnchor"),
          value:
            group.equityValueAnchor === null
              ? t("unavailable")
              : formatAmount(group.equityValueAnchor),
        },
        {
          key: "cashAnchor",
          label: t("cashAnchor"),
          value: group.cashAnchor === null ? t("unavailable") : formatAmount(group.cashAnchor),
        },
        {
          key: "revenueAnchor",
          label: t("revenueAnchor"),
          value:
            group.revenueAnchor === null ? t("unavailable") : formatAmount(group.revenueAnchor),
        },
        {
          key: "sectorCount",
          label: t("sectorCount"),
          value: formatCount(group.sectorCount),
          sub: t("footprint", {
            regions: group.regionCount,
            countries: group.countries.length,
          }),
        },
      ]
    : [];

  return (
    <CorpLedgerProvider>
      <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
        <PanelState loading={loading} error={error}>
          {group && (
            <>
              <nav
                aria-label={t("title")}
                className="flex items-center gap-1.5 text-body-sm text-muted"
              >
                <Link
                  href="/market?tab=sub-groups"
                  className="transition-colors hover:text-foreground"
                >
                  {t("back")}
                </Link>
              </nav>

              <header className="flex flex-wrap items-start justify-between gap-4 border-b border-card-border pb-4">
                <div className="flex min-w-0 items-center gap-4">
                  <CorporationLogo logoUrl={group.logoUrl} name={group.name} size="h-14 w-14" />
                  <div className="min-w-0 space-y-1">
                    <span className="inline-block rounded-[3px] border border-primary px-2 py-0.5 text-body-sm font-semibold uppercase tracking-[0.1em] text-foreground">
                      {t("title")}
                    </span>
                    <h1 className="break-words text-heading font-bold tracking-tight sm:text-display">
                      {group.name}
                    </h1>
                    <Link
                      className="block break-words text-body-sm text-muted hover:text-foreground hover:underline"
                      href={`/corporation/${group.pathId}`}
                    >
                      {group.parentName}
                    </Link>
                  </div>
                </div>
                {group.parentGroupId && (
                  <Link
                    className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-2.5 text-body-sm font-medium text-info hover:bg-card-elevated"
                    href={`/corporation/${group.parentGroupId}/group`}
                  >
                    {t("parentGroup")}
                  </Link>
                )}
              </header>

              <nav aria-label={t("sections")}>
                <div className={PILL_TRACK}>
                  <span className={`px-3 py-1 text-body-sm ${pillClass(true)}`}>
                    {t("overview")}
                  </span>
                </div>
              </nav>

              <NoticeStrip tone="info" tag="PUBLIC">
                <span className="text-muted">{t("publicNote")}</span>
              </NoticeStrip>

              <FiguresGrid cells={figureCells} columns={{ base: 2, md: 4, lg: 4 }} />

              <p className="text-body-sm text-muted">{t("basis")}</p>

              <DenseSection title={t("members")} meta={formatCount(group.members.length)}>
                {group.members.length > 0 && (
                  <TableScroll>
                    <table className="w-full border-collapse">
                      <thead>
                        <tr>
                          <Th>{t("name")}</Th>
                          <Th align="right">{t("revenueAnchor")}</Th>
                          <Th align="right">{t("cashAnchor")}</Th>
                          <Th align="right">{t("members")}</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.members.map((m) => {
                          const directSubs = childCounts.get(m.id) ?? 0;
                          return (
                            <tr key={m.id}>
                              <Td>
                                <div className="flex items-center gap-2.5">
                                  <CorporationLogo name={m.name} logoUrl={m.logoUrl} />
                                  <div className="min-w-0">
                                    <Link
                                      href={`/corporation/${m.pathId}`}
                                      className="block truncate font-semibold text-foreground hover:text-primary"
                                    >
                                      {m.name}
                                    </Link>
                                    {m.id !== group.id && directSubs > 0 && (
                                      <Link
                                        className="text-body-sm text-info hover:underline"
                                        href={`/corporation/${m.pathId}/group`}
                                      >
                                        {t("viewGroup")}
                                      </Link>
                                    )}
                                  </div>
                                </div>
                              </Td>
                              <Td align="right" numeric>
                                {m.revenueAnchor === null
                                  ? t("unavailable")
                                  : formatAmount(m.revenueAnchor)}
                              </Td>
                              <Td align="right" numeric>
                                {m.cashAnchor === null
                                  ? t("unavailable")
                                  : formatAmount(m.cashAnchor)}
                              </Td>
                              <Td align="right" numeric>
                                {t("memberSummary", {
                                  revenue:
                                    m.revenueAnchor === null
                                      ? t("unavailable")
                                      : formatAmount(m.revenueAnchor),
                                  count: directSubs,
                                })}
                              </Td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </TableScroll>
                )}
              </DenseSection>
            </>
          )}
        </PanelState>
      </main>
    </CorpLedgerProvider>
  );
}
