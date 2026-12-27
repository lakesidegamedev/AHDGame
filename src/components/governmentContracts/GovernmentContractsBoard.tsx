"use client";
import { countryUrl, regionUrl } from "@/lib/urls";
import { CountryFlag } from "@/components/CountryFlag";
import { Skeleton } from "@/components/ui/Skeleton";
import { CardSkeleton } from "@/components/ui/loading-skeletons";
import type { CountryId } from "@/lib/constants/countriesCore";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type {
  AwardedBoardSummary,
  ContractType,
  TenderTab,
  TenderView,
} from "@/lib/governmentContracts/types";
import {
  PublishTenderForm,
  BidForm,
  contractPost,
  inputClass,
  buttonClass,
  type ContractAccess,
} from "./ContractForms";
import {
  contractLocalAmount,
  validContractQuote,
} from "@/lib/governmentContracts/rules/presentation";
import { apiErrorText } from "@/lib/errors/catalog";
import type { DefenceBoardPostingView } from "@/lib/cabinet/defenceBoardView";
import { RequirementsBoardPanel } from "./RequirementsBoardPanel";

const ContractorShareChart = dynamic(() => import("./ContractorShareChart"));
const AwardedValueChart = dynamic(() => import("./AwardedValueChart"));

interface Listing {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  currentTurn: number;
  tenders: Omit<TenderView, "bids" | "canManage" | "bidCount">[];
  /** Open requirements the ministry is posting for this country. Absent on extraction-only views. */
  requirements?: DefenceBoardPostingView[];
  /** Country-wide awarded figures, present only on the awarded tab. */
  awardedSummary?: AwardedBoardSummary;
}
async function readJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, cache: "no-store" });
  const data = await res.json();
  if (!res.ok) throw new Error(apiErrorText(data, "Government contracts could not be loaded."));
  return data as T;
}
export function GovernmentContractsBoard({
  countryId,
  countryName,
  tab = "active",
  type = "all",
  page = 1,
  embedded = false,
  focusTenderId,
  supplier = "all",
}: {
  countryId: string;
  countryName: string;
  tab?: TenderTab;
  type?: ContractType | "all";
  page?: number;
  embedded?: boolean;
  focusTenderId?: string;
  supplier?: string;
}) {
  const t = useTranslations("corporations.governmentContracts");
  const router = useRouter();
  const [listing, setListing] = useState<Listing | null>(null),
    [access, setAccess] = useState<ContractAccess | null>(null);
  const [accessError, setAccessError] = useState(false);
  const [error, setError] = useState(""),
    [refresh, setRefresh] = useState(0),
    [publishing, setPublishing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const base = `/country/${countryId.toLowerCase()}/government-contracts`;
  const api = `/api/country/${countryId}/government-contracts`;
  useEffect(() => {
    const controller = new AbortController();
    readJson<Listing>(
      `${api}?tab=${tab}&type=${type}&page=${page}&supplier=${supplier}`,
      controller.signal
    )
      .then((data) => {
        if (!controller.signal.aborted) {
          setListing(data);
          setError("");
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [api, tab, type, page, supplier, refresh]);
  useEffect(() => {
    const controller = new AbortController();
    readJson<ContractAccess>(`${api}/access`, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setAccess(data);
          setAccessError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAccess(null);
          setAccessError(true);
        }
      });
    return () => controller.abort();
  }, [api, refresh]);
  const href = (nextTab: TenderTab, nextType: string, nextPage: number, nextSupplier = supplier) =>
    `${base}?tab=${nextTab}&type=${nextType}&page=${nextPage}${nextSupplier !== "all" ? `&supplier=${nextSupplier}` : ""}`;
  const reload = () => {
    setRefresh((n) => n + 1);
    setPublishing(false);
  };
  return (
    <section className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          {!embedded ? (
            <nav
              className="mb-1.5 flex items-center gap-1.5 text-body-sm text-muted"
              aria-label="Breadcrumb"
            >
              <Link
                href={countryUrl(countryId as CountryId)}
                className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
              >
                <CountryFlag country={countryId as CountryId} size="sm" />
                <span>{countryName}</span>
              </Link>
              <span aria-hidden>/</span>
              <span className="font-medium text-foreground">{t("heading")}</span>
            </nav>
          ) : (
            <p className="inline-flex items-center gap-1.5 text-body-sm font-semibold uppercase tracking-wider text-muted">
              <CountryFlag country={countryId as CountryId} size="sm" />
              <span>{countryName}</span>
            </p>
          )}
          <h1 className={embedded ? "text-heading font-bold" : "text-display font-bold"}>
            {t("heading")}
          </h1>
          <p className="mt-2 max-w-2xl text-body text-muted">{t("intro")}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          {embedded && (
            <Link className="text-body text-primary" href={href(tab, type, 1)}>
              {t("openBoard")}
            </Link>
          )}
          {access &&
            access.enabled !== false &&
            (access.defence || access.nationalExtraction || access.regionalExtraction) && (
              <button className={buttonClass} onClick={() => setPublishing((v) => !v)}>
                {publishing ? t("closeForm") : t("publish")}
              </button>
            )}
        </div>
      </header>
      {access?.enabled === false && (
        <p role="status" className="rounded-xl border border-warning bg-warning/10 p-4 text-body">
          {t("featureDisabled")}
        </p>
      )}
      {focusTenderId && supplier === "all" && (
        <TenderDetails
          countryId={countryId}
          tenderId={focusTenderId}
          access={access}
          onChange={reload}
          showTitle
        />
      )}
      {accessError && !error && (
        <div role="alert" className="rounded-xl border border-card-border bg-card p-4">
          <p className="text-body text-muted">{t("actionsLoadFailed")}</p>
          <button type="button" className="mt-2 text-body text-primary" onClick={reload}>
            {t("retry")}
          </button>
        </div>
      )}
      {publishing && access && access.enabled !== false && (
        <PublishTenderForm
          countryId={countryId}
          access={access}
          initialType={type === "all" ? undefined : type}
          onDone={(publishedType) => {
            reload();
            if (!embedded || (type !== "all" && publishedType !== type))
              router.push(href("active", publishedType ?? type, 1));
          }}
        />
      )}
      {listing?.requirements !== undefined && (
        <RequirementsBoardPanel countryName={countryName} postings={listing.requirements} />
      )}
      <nav
        aria-label={t("tabsLabel")}
        className="flex gap-5 overflow-x-auto border-b border-card-border"
      >
        {(["active", "closed", "awarded", "contractors", "canceled"] as TenderTab[]).map((key) => {
          const active = tab === key;
          return (
            <Link
              key={key}
              href={href(key, type, 1)}
              aria-current={active ? "page" : undefined}
              className={`shrink-0 whitespace-nowrap border-b-2 px-1 pb-2.5 pt-1 text-body font-medium transition-colors ${
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:text-foreground"
              }`}
            >
              {t(`tabs.${key}`)}
            </Link>
          );
        })}
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-3 text-body">
          <span className="whitespace-nowrap">{t("type")}</span>
          <select
            className="min-w-0 rounded-lg border border-card-border bg-background px-3 py-2 text-body"
            value={type}
            onChange={(e) => router.push(href(tab, e.target.value, 1))}
          >
            <option value="all">{t("allTypes")}</option>
            {(["defence", "extraction"] as ContractType[]).map((key) => (
              <option key={key} value={key}>
                {t(`types.${key}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 max-w-full flex-wrap items-center gap-3 text-body">
          <span>{t("viewerFilter")}</span>
          <select
            className={`${inputClass} min-w-0 max-w-full sm:w-auto`}
            value={supplier}
            onChange={(e) => router.push(href(tab, type, 1, e.target.value))}
          >
            <option value="all">{t("viewerAll")}</option>
            <option value="mine" disabled={!access?.corporations?.length}>
              {t("viewerMine")}
            </option>
            {access?.corporations?.map((corp) => (
              <option key={corp._id} value={corp._id}>
                {corp.name}
              </option>
            ))}
          </select>
        </label>
        {listing && (
          <p className="font-mono text-body tabular-nums text-muted">
            {t("results", { count: listing.total })}
          </p>
        )}
      </div>
      {supplier !== "all" && <p className="text-body text-muted">{t("viewerFilterHint")}</p>}
      {tab === "awarded" && listing?.awardedSummary && (
        <AwardedSummary summary={listing.awardedSummary} />
      )}
      {tab === "contractors" && listing?.awardedSummary && (
        <ContractorsSummary summary={listing.awardedSummary} />
      )}
      {error ? (
        <div role="alert" className="rounded-xl border border-error/30 bg-card p-5">
          <p>{error}</p>
          <button className="mt-3 text-primary" onClick={reload}>
            {t("retry")}
          </button>
        </div>
      ) : !listing ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">{t("loading")}</span>
          {Array.from({ length: 3 }).map((_, i) => (
            <CardSkeleton key={i} className="space-y-2.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-5 w-72" />
              <Skeleton className="h-4 w-full" />
            </CardSkeleton>
          ))}
        </div>
      ) : tab === "contractors" ? null : !listing.tenders.length ? (
        <div className="rounded-xl border border-card-border bg-card p-8 text-center shadow-card">
          <h2 className="font-semibold">{t(`empty.${tab}`)}</h2>
          <p className="mt-2 text-body text-muted">
            {page > listing.totalPages ? t("pageOutOfRange") : t("emptyHint")}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {listing.tenders
            .filter((row) => supplier !== "all" || row._id !== focusTenderId)
            .map((row) => {
              const closingSoon = row.tab === "active" && row.closesTurn - listing.currentTurn <= 6;
              return (
                <article
                  key={row._id}
                  className={`rounded-xl border border-card-border bg-card p-5 shadow-card ${
                    closingSoon ? "border-l-2 border-l-warning" : ""
                  }`}
                >
                  <div className="flex flex-wrap justify-between gap-3">
                    <div>
                      <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                        {t(`types.${row.terms.type}`)}
                      </span>
                      <h2 className="mt-1 text-heading font-semibold">{row.title}</h2>
                    </div>
                    <span
                      className={`self-start rounded-full border px-3 py-1 text-body-sm font-medium ${
                        closingSoon
                          ? "border-warning/30 bg-warning/10 text-warning"
                          : "border-card-border text-muted"
                      }`}
                    >
                      {t(`tabs.${row.tab}`)}
                    </span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-body text-muted">{row.description}</p>
                  <dl className="mt-4 grid gap-3 text-body sm:grid-cols-3">
                    <div>
                      <dt className="text-muted">{t("closesTurn")}</dt>
                      <dd>{row.closesTurn}</dd>
                    </div>
                    <div>
                      <dt className="text-muted">{t("awardDeadline")}</dt>
                      <dd>{row.awardDeadlineTurn}</dd>
                    </div>
                    <div>
                      <dt className="text-muted">{t("scope")}</dt>
                      <dd>
                        {row.terms.type === "defence"
                          ? t("defenceSummary", {
                              lots: row.terms.lots,
                              component: t(`domains.${row.terms.component}`),
                              grade: row.terms.grade,
                            })
                          : t("extractionSummary", {
                              state: row.terms.stateId,
                              resource: row.terms.resource,
                              share: row.terms.share * 100,
                            })}
                      </dd>
                    </div>
                  </dl>
                  {row.terms.type === "extraction" && <ExtractionScope row={row} />}
                  {row.awardReason && (
                    <p className="mt-3 text-body">
                      {t("awardReason")}: {row.awardReason}
                    </p>
                  )}
                  {row.cancellationReason && (
                    <p className="mt-3 text-body text-muted">{row.cancellationReason}</p>
                  )}
                  <button
                    className="mt-4 text-body font-semibold text-primary"
                    aria-expanded={selected === row._id}
                    onClick={() => setSelected(selected === row._id ? null : row._id)}
                  >
                    {selected === row._id ? t("hideDetails") : t("viewDetails")}
                  </button>
                  {selected === row._id && (
                    <TenderDetails
                      countryId={countryId}
                      tenderId={row._id}
                      access={access}
                      onChange={reload}
                    />
                  )}
                </article>
              );
            })}
        </div>
      )}
      {listing && tab !== "contractors" && (
        <nav
          aria-label={t("paginationLabel")}
          className="flex items-center justify-between gap-3 border-t border-card-border pt-4"
        >
          {page > 1 ? (
            <Link className="text-body text-primary" href={href(tab, type, page - 1)}>
              {t("previous")}
            </Link>
          ) : (
            <span className="text-body text-muted">{t("previous")}</span>
          )}
          <span className="text-body text-muted">
            {t("page", { page, total: listing.totalPages })}
          </span>
          {page < listing.totalPages ? (
            <Link className="text-body text-primary" href={href(tab, type, page + 1)}>
              {t("next")}
            </Link>
          ) : (
            <span className="text-body text-muted">{t("next")}</span>
          )}
        </nav>
      )}
    </section>
  );
}
function AwardedSummary({ summary }: { summary: AwardedBoardSummary }) {
  const [showCharts, setShowCharts] = useState(false);
  const { contractors, ministerAwards, awards, awardedCount } = summary;
  if (!contractors.length && !ministerAwards.length) return null;
  return (
    <div className="space-y-4">
      {contractors.length > 0 && (
        <section className="rounded-xl border border-card-border bg-card">
          <div className="border-b border-card-border px-4 py-2.5">
            <h2 className="text-body-lg font-semibold text-foreground">
              Top contractors by value signed
            </h2>
            <p className="mt-0.5 text-body-sm text-muted">
              All {awardedCount} awarded contracts in this country, grouped by corporation and
              ranked by signed value in national budget units. Top 10 shown.
            </p>
          </div>
          <ol className="divide-y divide-card-border">
            {contractors.map((c, i) => (
              <li
                key={c.corporationId}
                className="flex items-center justify-between gap-3 px-4 py-2.5"
              >
                <div className="flex min-w-0 items-baseline gap-3">
                  <span className="tabular w-4 shrink-0 text-body-sm text-muted">{i + 1}</span>
                  <div className="min-w-0">
                    <div className="truncate text-body-sm font-medium text-foreground">
                      <Link
                        href={`/corporation/${c.corporationId}`}
                        className="text-primary hover:underline"
                      >
                        {c.name}
                      </Link>
                    </div>
                    <div className="text-body-sm text-muted">
                      {c.orders} {c.orders === 1 ? "contract" : "contracts"}
                    </div>
                  </div>
                </div>
                <div className="tabular shrink-0 text-right text-body-sm text-foreground">
                  {c.value.toLocaleString()}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}
      {ministerAwards.length > 0 && (
        <section className="rounded-xl border border-card-border bg-card">
          <div className="border-b border-card-border px-4 py-2.5">
            <h2 className="text-body-lg font-semibold text-foreground">
              Contracts made by the minister
            </h2>
            <p className="mt-0.5 text-body-sm text-muted">
              Tenders the defence minister awarded to a corporation they own or hold a stake in.
              Each carries a public disclosure and a favorability cost.
            </p>
          </div>
          <ul className="divide-y divide-card-border">
            {ministerAwards.map((award) => (
              <li
                key={award.tenderId}
                className="flex items-center justify-between gap-3 px-4 py-2.5"
              >
                <div className="min-w-0">
                  <div className="truncate text-body-sm font-medium text-foreground">
                    {award.title}
                  </div>
                  <div className="text-body-sm text-muted">
                    <Link
                      href={`/corporation/${award.corporationId}`}
                      className="text-primary hover:underline"
                    >
                      {award.corporationName}
                    </Link>
                    {" · "}
                    {award.ministerName ?? "the minister"}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="tabular text-body-sm text-foreground">
                    {award.value.toLocaleString()}
                  </div>
                  <div className="text-body-sm text-muted">
                    {award.favorabilityPenalty.toFixed(1)} favorability
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {contractors.length > 0 && (
        <div className="flex items-center gap-2">
          <button type="button" className={buttonClass} onClick={() => setShowCharts((v) => !v)}>
            {showCharts ? "Hide charts" : "Show charts"}
          </button>
        </div>
      )}
      {showCharts && contractors.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2">
          <ContractorShareChart contractors={contractors} />
          <AwardedValueChart awards={awards} />
        </div>
      )}
    </div>
  );
}
function ContractorsSummary({ summary }: { summary: AwardedBoardSummary }) {
  const { contractors } = summary;
  if (!contractors.length) return null;
  const total = contractors.reduce((s, c) => s + c.value, 0);
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-card-border bg-card">
        <div className="border-b border-card-border px-4 py-2.5">
          <h2 className="text-body-lg font-semibold text-foreground">
            Top contractors by value signed
          </h2>
          <p className="mt-0.5 text-body-sm text-muted">
            Top 10 corporations by total signed contract value. Total contracted across all shown:{" "}
            {total.toLocaleString()}.
          </p>
        </div>
        <ol className="divide-y divide-card-border">
          {contractors.map((c, i) => (
            <li
              key={c.corporationId}
              className="flex items-center justify-between gap-3 px-4 py-2.5"
            >
              <div className="flex min-w-0 items-baseline gap-3">
                <span className="tabular w-4 shrink-0 text-body-sm text-muted">{i + 1}</span>
                <div className="min-w-0">
                  <div className="truncate text-body-sm font-medium text-foreground">
                    <Link
                      href={`/corporation/${c.corporationId}`}
                      className="text-primary hover:underline"
                    >
                      {c.name}
                    </Link>
                  </div>
                  <div className="text-body-sm text-muted">
                    {c.orders} {c.orders === 1 ? "contract" : "contracts"}
                  </div>
                </div>
              </div>
              <div className="tabular shrink-0 text-right text-body-sm text-foreground">
                {c.value.toLocaleString()}
              </div>
            </li>
          ))}
        </ol>
      </section>
      <ContractorShareChart contractors={contractors} />
    </div>
  );
}
function extractionMoney(amount: number, row: TenderView): string | null {
  return validContractQuote(row.currencyQuote)
    ? `${contractLocalAmount(amount, row.currencyQuote).toLocaleString(undefined, { maximumSignificantDigits: 12 })} ${row.currencyQuote.code}`
    : null;
}
function ExtractionScope({
  row,
}: {
  row: Pick<TenderView, "terms" | "capacityQuote" | "countryId">;
}) {
  const t = useTranslations("corporations.governmentContracts");
  if (row.terms.type !== "extraction") return null;
  return (
    <div className="mt-3 space-y-2 text-body text-muted">
      <p>
        {row.capacityQuote
          ? t("capacityQuantity", {
              allocated: row.capacityQuote.allocatedDailyUnits,
              total: row.capacityQuote.totalDailyUnits,
              resource: row.terms.resource,
            })
          : t("capacityUnavailable")}
      </p>
      <p>{t("capacityBasis")}</p>
      <Link
        className="inline-block text-primary"
        href={`${regionUrl(row.countryId.toLowerCase(), row.terms.stateId)}?tab=resources`}
      >
        {t("regionResources")}
      </Link>
    </div>
  );
}
function TenderDetails({
  countryId,
  tenderId,
  access,
  onChange,
  showTitle = false,
}: {
  countryId: string;
  tenderId: string;
  access: ContractAccess | null;
  onChange: () => void;
  showTitle?: boolean;
}) {
  const t = useTranslations("corporations.governmentContracts");
  const [detail, setDetail] = useState<{ tender: TenderView; currentTurn: number } | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [version, setVersion] = useState(0);
  const [selected, setSelected] = useState(""),
    [reason, setReason] = useState("");
  const [acknowledgeConflict, setAcknowledgeConflict] = useState(false);
  const api = `/api/country/${countryId}/government-contracts/${tenderId}`;
  useEffect(() => {
    const c = new AbortController();
    readJson<{ tender: TenderView; currentTurn: number }>(api, c.signal)
      .then((data) => {
        if (!c.signal.aborted) {
          setDetail(data);
          setAcknowledgeConflict(false);
          setError("");
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [api, version]);
  const reload = () => {
    setVersion((v) => v + 1);
    onChange();
  };
  async function action(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await contractPost(`${api}/${path}`, body);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("actionFailed"));
    } finally {
      setBusy(false);
    }
  }
  if (!detail)
    return (
      <div className="mt-4" role={error ? "alert" : "status"}>
        {error || t("loading")}
        {error && (
          <button type="button" className="ml-3 text-primary" onClick={reload}>
            {t("retry")}
          </button>
        )}
      </div>
    );
  const row = detail.tender,
    terms = row.terms;
  const warning = row.awardWarnings?.[row.winningCorporationId || selected];
  return (
    <div className="mt-4 space-y-4 border-t border-card-border pt-4">
      {showTitle && (
        <h2 className="text-heading font-semibold">
          {row.title} <span className="text-body text-muted">({t(`tabs.${row.tab}`)})</span>
        </h2>
      )}
      {terms.type === "defence" ? (
        <p className="text-body">
          {t("defenceTerms", { amount: terms.maximumPricePerLot, country: countryId })}
        </p>
      ) : (
        <div className="space-y-2 text-body">
          <p className="font-semibold">{t("extractionPayment")}</p>
          {showTitle && (
            <>
              <p>
                {t("extractionSummary", {
                  state: terms.stateId,
                  resource: terms.resource,
                  share: terms.share * 100,
                })}
              </p>
              <ExtractionScope row={row} />
            </>
          )}
          <p>
            {t("extractionTermsLocal", {
              fee: extractionMoney(terms.minimumSigningFeeAnchor, row) ?? t("currencyUnavailable"),
              royalty: terms.royaltyRatePerTurn * 100,
              term: terms.termTurns,
            })}
          </p>
          <p className="text-muted">{t("royaltyBasis")}</p>
          <p className="text-muted">{t("extractionAfterAward")}</p>
          <p className="text-muted">{t("exchangeNote")}</p>
        </div>
      )}
      {row.tab === "active" && <p className="text-body text-muted">{t("sealed")}</p>}
      <h3 className="font-semibold">{row.tab === "active" ? t("yourBid") : t("submittedBids")}</h3>
      {row.bids.length === 0 ? (
        <p className="text-body text-muted">{t("noBids")}</p>
      ) : (
        <ul className="divide-y divide-card-border">
          {row.bids.map((b) => (
            <li
              key={b.corporationId}
              className="flex flex-wrap items-center justify-between gap-3 py-3"
            >
              <span>
                <Link
                  href={`/corporation/${b.corporationId}`}
                  className="text-primary hover:underline"
                >
                  {b.corporationName}
                </Link>
                {b.withdrawn && (
                  <span className="ml-2 text-body-sm text-muted">{t("withdrawn")}</span>
                )}
              </span>
              <span className="text-body">
                {terms.type === "defence"
                  ? `${b.amount.toLocaleString()} ${t("localPerLot", { country: countryId })}`
                  : (extractionMoney(b.amount, row) ?? t("currencyUnavailable"))}
              </span>
              {row.canManage && row.tab === "closed" && !b.withdrawn && (
                <label className="flex gap-2 text-body">
                  <input
                    type="radio"
                    name={`winner-${row._id}`}
                    value={b.corporationId}
                    checked={(row.winningCorporationId || selected) === b.corporationId}
                    disabled={row.status === "awarding"}
                    onChange={() => {
                      setSelected(b.corporationId);
                      setAcknowledgeConflict(false);
                    }}
                  />
                  {t("selectBid")}
                </label>
              )}
            </li>
          ))}
        </ul>
      )}
      {!!row.bidHistory?.length && (
        <details className="rounded-lg border border-card-border p-4">
          <summary className="cursor-pointer text-body font-semibold">{t("bidHistory")}</summary>
          <ul className="mt-3 space-y-2 text-body text-muted">
            {row.bidHistory.map((b) => (
              <li key={b.corporationId + ":" + b.revision}>
                {t("historyEntry", {
                  corporation: b.corporationName,
                  revision: b.revision,
                  turn: b.submittedTurn,
                  amount:
                    terms.type === "extraction"
                      ? (extractionMoney(b.amount, row) ?? t("currencyUnavailable"))
                      : `${b.amount.toLocaleString()} ${t("localPerLot", { country: countryId })}`,
                  status: b.withdrawn ? t("withdrawn") : t("recordedBid"),
                })}
              </li>
            ))}
          </ul>
        </details>
      )}
      {row.tab === "active" && access && (
        <BidForm key={version} countryId={countryId} tender={row} access={access} onDone={reload} />
      )}
      {row.canManage && (row.tab === "active" || row.tab === "closed") && (
        <div className="space-y-3 rounded-lg border border-card-border p-4">
          <label className="block text-body">
            {t("publicReason")}
            <textarea
              className={inputClass}
              value={row.status === "awarding" ? row.awardReason : reason}
              disabled={row.status === "awarding"}
              onChange={(e) => setReason(e.target.value)}
              minLength={10}
              maxLength={1000}
            />
          </label>
          {warning && row.status !== "awarding" && (
            <div role="alert" className="space-y-2 rounded-lg border border-warning p-3 text-body">
              <p>
                {t(warning.basis === "owner" ? "ownerWarning" : "stakeWarning", {
                  stake: warning.stakeShare * 100,
                  penalty: warning.favorabilityPenalty,
                })}
              </p>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={acknowledgeConflict}
                  onChange={(e) => setAcknowledgeConflict(e.target.checked)}
                />
                {t("acknowledgeConflict")}
              </label>
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            {row.tab === "closed" && (
              <button
                disabled={
                  (access?.enabled === false && row.status !== "awarding") ||
                  busy ||
                  !(row.winningCorporationId || selected) ||
                  (row.status !== "awarding" &&
                    (reason.trim().length < 10 || (!!warning && !acknowledgeConflict)))
                }
                className={buttonClass}
                onClick={() =>
                  void action("award", {
                    corporationId: row.winningCorporationId || selected,
                    reason: row.awardReason || reason,
                    acknowledgeConflict,
                  })
                }
              >
                {row.status === "awarding" ? t("resumeAward") : t("award")}
              </button>
            )}
            {row.status !== "awarding" && (
              <button
                disabled={busy || reason.trim().length < 10}
                className="text-body text-error disabled:opacity-50"
                onClick={() => void action("cancel", { reason })}
              >
                {t("cancelTender")}
              </button>
            )}
          </div>
        </div>
      )}
      {row.tab === "awarded" && (
        <p className="text-body">{t("contractReference", { id: row.contractId })}</p>
      )}
      {row.tab === "awarded" && row.selfDealing && (
        <p className="text-body text-warning">
          {t("selfDealing", {
            name: row.selfDealing.ministerName ?? "",
            penalty: row.selfDealing.favorabilityPenalty,
          })}
        </p>
      )}
      {error && (
        <p role="alert" className="text-body text-error">
          {error}
          <button type="button" className="ml-3 text-primary" onClick={reload}>
            {t("retry")}
          </button>
        </p>
      )}
    </div>
  );
}
