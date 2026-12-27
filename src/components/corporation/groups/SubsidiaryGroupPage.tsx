"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Building2, ChartNoAxesCombined, Compass, Network, Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { Skeleton } from "@/components/ui/Skeleton";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { DenseSection, SmallButton } from "../dense/DenseKit";
import { CorpLedgerProvider } from "../ledger/LedgerContext";
import { CorporationLogo } from "../CorporationLogo";
import { GroupOverviewCard, type GroupOverviewPayload } from "../GroupOverviewCard";
import { GroupOverviewDashboard } from "./GroupOverviewDashboard";
import { GroupFinancialComparison } from "./GroupFinancialComparison";
import { GroupDirections } from "./GroupDirections";
import { GroupRestructureModal, type RestructureModalState } from "./GroupRestructureModals";
import { useGroupManagement } from "./useGroupManagement";
import styles from "./GroupPage.module.css";

const GroupSupplyChain = dynamic(
  () => import("./GroupSupplyChain").then((m) => ({ default: m.GroupSupplyChain })),
  {
    loading: () => (
      <div className="space-y-4">
        <Skeleton className="h-10 w-48 rounded-[var(--corp-rad,6px)]" />
        <Skeleton className="h-64 w-full rounded-[var(--corp-rad,6px)]" />
      </div>
    ),
  }
);

const sectionIcons = [Building2, ChartNoAxesCombined, Compass, Network];

export function SubsidiaryGroupPage({ corpId }: { corpId: string }) {
  const t = useTranslations("corporations.group");
  const { data, loading, error, busy, save, restructure, payoffBonds, refresh } =
    useGroupManagement(corpId);
  const section = useSyncExternalStore(subscribeSection, currentSection, () => "overview");
  const [groupPayload, setGroupPayload] = useState<GroupOverviewPayload | null>(null);
  const [sheetError, setSheetError] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [modal, setModal] = useState<RestructureModalState>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/corporations/" + corpId + "/group", { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(t("loadFailed"));
        const payload = await res.json();
        setSheetError("");
        setGroupPayload(payload);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setSheetError(e.message);
      });
    return () => controller.abort();
  }, [corpId, t]);

  const sheet = groupPayload?.group ?? null;

  if (loading && !data) {
    return (
      <div className="mx-auto max-w-7xl p-6">
        <p role="status">{t("loading")}</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="mx-auto max-w-7xl space-y-3 p-6">
        <h1 className="text-heading font-bold">{t("title")}</h1>
        <p role={error ? "alert" : undefined}>{error || t("noGroup")}</p>
        <Link href={"/corporation/" + corpId} className="text-info hover:underline">
          {t("viewCorporation")}
        </Link>
      </div>
    );
  }

  const rootMember = data.members.find((m) => m.isRoot);
  const bankCount = data.members.filter((m) => Boolean(m.bankCharter)).length;
  const unformalizedCount = data.members.filter(
    (m) => !m.isRoot && m.isFormalized === false
  ).length;
  const formalizedSubCount = data.members.filter(
    (m) => !m.isRoot && m.isFormalized !== false
  ).length;

  async function withdrawSale(offerId: string) {
    if (!data) return;
    setSheetError("");
    try {
      const res = await fetch(`/api/corporations/${data.rootId}/deals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "withdraw", offerId }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || t("withdrawSaleFailed"));
      await refresh();
    } catch (e) {
      setSheetError(e instanceof Error ? e.message : t("withdrawSaleFailed"));
    }
  }

  async function uploadLogo(file: File | undefined) {
    if (!file || !data) return;
    setUploading(true);
    setSheetError("");
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("corporationId", data.rootId);
      form.set("target", "group");
      const res = await fetch("/api/upload/corporation-logo", { method: "POST", body: form });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || t("saveFailed"));
      await refresh();
    } catch (e) {
      setSheetError(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setUploading(false);
    }
  }

  return (
    <CorpLedgerProvider>
      <div className={`${styles.page} mx-auto max-w-7xl space-y-5 p-4 sm:p-6`}>
        {/* Breadcrumb matching /corporation/[id] */}
        <nav
          aria-label={t("breadcrumb")}
          className="flex items-center gap-1.5 text-body-sm text-muted"
        >
          <Link
            href={"/corporation/" + (rootMember?.pathId ?? data.rootId)}
            className="transition-colors hover:text-foreground"
          >
            {t("parentCorporation")}
          </Link>
          <span aria-hidden>/</span>
          <span className="truncate font-medium text-foreground">{t("title")}</span>
        </nav>

        {/* Native Corporation Masthead */}
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-card-border pb-4">
          <div className="flex min-w-0 items-center gap-4">
            <CorporationLogo
              logoUrl={data.settings.logoUrl}
              name={data.settings.name}
              size="h-14 w-14"
            />
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                <span className="rounded-[3px] border border-primary px-2 py-0.5 text-foreground">
                  {t("title")}
                </span>
                <span>{t("memberCount", { count: data.members.length })}</span>
                {bankCount > 0 && (
                  <span className="text-success">
                    {bankCount} {bankCount === 1 ? "Bank" : "Banks"}
                  </span>
                )}
                {unformalizedCount > 0 && (
                  <span className="text-warning">{unformalizedCount} unformalized</span>
                )}
              </div>
              <h1 className="break-words text-heading font-bold tracking-tight sm:text-display">
                {data.settings.name}
              </h1>
            </div>
          </div>

          {data.canManage && (
            <div className="flex flex-wrap items-center gap-1.5">
              {data.members.length >= 2 && (
                <>
                  <SmallButton tone="primary" onClick={() => setModal({ kind: "merge" })}>
                    Merge companies
                  </SmallButton>
                  <SmallButton onClick={() => setModal({ kind: "transfer", fromId: data.rootId })}>
                    Move sectors
                  </SmallButton>
                  {formalizedSubCount > 0 && (
                    <SmallButton onClick={() => setModal({ kind: "sell" })}>
                      {t("sellSubsidiary")}
                    </SmallButton>
                  )}
                </>
              )}
              <button
                type="button"
                className="inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-2.5 font-sans text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
                aria-expanded={section === "overview" && editingIdentity}
                aria-controls="group-identity-editor"
                onClick={() => {
                  setEditingIdentity(section !== "overview" || !editingIdentity);
                  if (section !== "overview") {
                    history.replaceState(null, "", "#overview");
                    window.dispatchEvent(new HashChangeEvent("hashchange"));
                  }
                }}
              >
                <Pencil size={13} aria-hidden="true" />
                {t("editIdentity")}
              </button>
            </div>
          )}
        </header>

        {(error || sheetError) && (
          <p role="alert" className="text-body-sm text-error">
            {error || sheetError}
          </p>
        )}

        {/* Native SuperTabNav pill bar */}
        <nav
          aria-label={t("sections")}
          className="flex items-center gap-1 overflow-x-auto border-b border-card-border pb-2"
        >
          <div className={PILL_TRACK}>
            {["overview", "financials", "directions", "supply"].map((key, index) => (
              <button
                key={key}
                className={`inline-flex shrink-0 items-center gap-1.5 px-3.5 py-1 text-body-sm focus-visible:outline-2 focus-visible:outline-info ${pillClass(section === key)}`}
                aria-pressed={section === key}
                onClick={() => {
                  history.replaceState(null, "", "#" + key);
                  window.dispatchEvent(new HashChangeEvent("hashchange"));
                }}
              >
                {(() => {
                  const Icon = sectionIcons[index];
                  return <Icon size={14} aria-hidden="true" />;
                })()}
                {t(key)}
              </button>
            ))}
          </div>
        </nav>

        {section === "overview" && (
          <div className="space-y-6">
            {data.canManage && editingIdentity && (
              <DenseSection id="group-identity-editor" title={t("identity")}>
                <div className="space-y-3 pt-2">
                  <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void save({ action: "identity", name: name ?? data.settings.name }).then(
                        (ok) => {
                          if (ok) {
                            setName(null);
                            setEditingIdentity(false);
                          }
                        }
                      );
                    }}
                  >
                    <label className="text-body-sm text-muted">
                      {t("groupName")}
                      <input
                        className="mt-1 block h-8 w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card px-2.5 text-body-sm text-foreground sm:min-w-72"
                        value={name ?? data.settings.name}
                        maxLength={60}
                        minLength={2}
                        onChange={(e) => setName(e.target.value)}
                        required
                      />
                    </label>
                    <SmallButton type="submit" tone="primary" disabled={busy}>
                      {t("save")}
                    </SmallButton>
                  </form>
                  <label className="block text-body-sm text-muted">
                    {t("groupLogo")}
                    <input
                      className="mt-1 block max-w-full text-body-sm text-muted file:mr-3 file:rounded-[4px] file:border file:border-card-border file:bg-card file:px-2.5 file:py-1 file:text-body-sm file:font-medium file:text-foreground"
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      disabled={uploading || busy}
                      onChange={(e) => void uploadLogo(e.target.files?.[0])}
                    />
                  </label>
                </div>
              </DenseSection>
            )}

            <GroupOverviewDashboard
              data={data}
              sheet={sheet}
              busy={busy}
              onOpenModal={data.canManage ? setModal : undefined}
              onFormalize={
                data.canManage
                  ? (targetCorpId) => {
                      void restructure({ action: "formalize", targetCorpId }, data.rootId);
                    }
                  : undefined
              }
              onWithdrawSale={data.canManage ? (offerId) => void withdrawSale(offerId) : undefined}
            />

            <details className="rounded-[var(--corp-rad,6px)] border border-card-border bg-card px-4 py-3">
              <summary className="cursor-pointer text-body-sm font-semibold text-foreground">
                {t("groupTaxStructure")}
              </summary>
              {groupPayload && (
                <div className="pt-3">
                  <GroupOverviewCard corpId={corpId} hideGroupLink payload={groupPayload} />
                </div>
              )}
            </details>
          </div>
        )}

        <div hidden={section !== "financials"}>
          <GroupFinancialComparison data={data} sheet={sheet} />
        </div>
        {section === "directions" && (
          <GroupDirections data={data} busy={busy} save={save} onRefresh={refresh} />
        )}
        {section === "supply" && <GroupSupplyChain data={data} busy={busy} save={save} />}

        {data.canManage && (
          <GroupRestructureModal
            modal={modal}
            data={data}
            busy={busy}
            onClose={() => setModal(null)}
            onSubmit={restructure}
            onPayoffBonds={payoffBonds}
            onRefresh={refresh}
          />
        )}
      </div>
    </CorpLedgerProvider>
  );
}

function subscribeSection(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}
function currentSection() {
  const hash = location.hash.slice(1);
  return ["overview", "financials", "directions", "supply"].includes(hash) ? hash : "overview";
}
