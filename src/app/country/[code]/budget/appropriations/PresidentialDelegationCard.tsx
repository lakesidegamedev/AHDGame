"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type { SupplyDocketView } from "@/lib/appropriations/docketView";
import type { NationalDelegateCandidate } from "@/lib/appropriations/delegation";
import type { NationalBudgetProfile } from "@/lib/appropriations/rules/countryBudgetProfile";
import { apiErrorText } from "@/lib/errors/catalog";

const control =
  "rounded-lg border border-card-border bg-background px-3 py-1.5 text-body-sm text-foreground focus:border-primary focus:outline-none";

export function PresidentialDelegationCard({
  countryId,
  authority,
  budgetProfile,
  scopeName,
  onUpdated,
}: {
  countryId: string;
  authority: NonNullable<SupplyDocketView["omnibusAuthority"]>;
  budgetProfile?: NationalBudgetProfile;
  scopeName?: string;
  onUpdated?: () => void;
}) {
  const t = useTranslations("appropriations.delegation");
  const [candidates, setCandidates] = useState<NationalDelegateCandidate[]>([]);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState(
    authority.activeDelegation?.delegateCharacterId ?? ""
  );
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const endpoint = `/api/country/${countryId.toLowerCase()}/appropriations/delegate`;
  const isExecutive = authority.isExecutive ?? authority.isPresident;
  const executiveTitle = budgetProfile?.executiveTitle ?? authority.executiveTitle ?? "President";
  const executiveName = authority.executiveName ?? authority.presidentName;
  const measureLabel = budgetProfile?.cosmetic.measureLabel ?? "four-year federal omnibus";
  const shortMeasureNoun = budgetProfile?.cosmetic.shortMeasureNoun ?? "omnibus";
  const originChamberName = budgetProfile?.originChamberName ?? "House";
  const countryLabel = scopeName ?? "United States";
  const chambersText = budgetProfile
    ? budgetProfile.bicameralVoting && budgetProfile.upperChamberShortName
      ? t("chambersOr", {
          lower: budgetProfile.originChamberShortName,
          upper: budgetProfile.upperChamberShortName,
        })
      : budgetProfile.originChamberShortName
    : t("chambersOr", { lower: "House", upper: "Senate" });
  const headingLabel =
    executiveTitle === "President"
      ? t("presidentialHeading")
      : t("executiveHeading", { executive: executiveTitle });

  useEffect(() => {
    if (!isExecutive) return;
    let active = true;
    async function load() {
      setLoadingCandidates(true);
      try {
        const res = await fetch(endpoint, { cache: "no-store" });
        if (!res.ok) return;
        const body = await res.json();
        if (active && Array.isArray(body.candidates)) {
          setCandidates(body.candidates);
        }
      } catch {
        // Ignore transient candidate-list errors; the executive can retry.
      } finally {
        if (active) setLoadingCandidates(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [isExecutive, endpoint]);

  async function saveDelegation(delegateCharacterId: string | null) {
    setSaving(true);
    setError("");
    setFeedback("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delegateCharacterId }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(apiErrorText(body, t("updateError")));
      }
      setFeedback(
        body.delegation
          ? t("delegatedFeedback", {
              noun: shortMeasureNoun,
              name: body.delegation.delegateName,
            })
          : t("clearedFeedback", { measure: measureLabel })
      );
      setSelectedId(body.delegation?.delegateCharacterId ?? "");
      onUpdated?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("updateErrorShort"));
    } finally {
      setSaving(false);
    }
  }

  if (isExecutive) {
    const term = search.trim().toLowerCase();
    const visible = candidates.filter(
      (candidate) =>
        !term ||
        candidate.name.toLowerCase().includes(term) ||
        (candidate.currentOffice ?? "").toLowerCase().includes(term)
    );
    return (
      <section
        className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card"
        aria-label={t("sectionAria", { executive: executiveTitle })}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border px-5 py-3">
          <div className="flex items-center gap-2.5">
            <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-primary" />
            <h2 className="text-body font-semibold text-foreground">{headingLabel}</h2>
          </div>
          <span className="text-body-sm text-muted">
            {t("currentDelegate")}{" "}
            <strong className="font-semibold text-foreground">
              {authority.activeDelegation
                ? t("delegateWithTurn", {
                    name: authority.activeDelegation.delegateName,
                    turn: authority.activeDelegation.delegatedAtTurn,
                  })
                : t("delegateNone", { executive: executiveTitle })}
            </strong>
          </span>
        </div>

        <div className="space-y-3 px-5 py-3.5">
          <p className="text-body-sm text-muted">
            {t("executiveExplanation", {
              executive: executiveTitle,
              measure: measureLabel,
              chamber: originChamberName,
              country: countryLabel,
            })}
          </p>

          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-body-sm font-medium text-muted">
              {t("filterPlayers", { country: countryLabel })}
              <input
                type="search"
                className={control}
                placeholder={t("searchPlaceholder")}
                value={search}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.preventDefault();
                }}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label className="flex min-w-[14rem] flex-1 flex-col gap-1 text-body-sm font-medium text-muted">
              {t("delegateWriter", { noun: shortMeasureNoun })}
              <select
                aria-label={t("delegateSelectAria")}
                className={control}
                disabled={saving || loadingCandidates}
                value={selectedId}
                onChange={(event) => setSelectedId(event.target.value)}
              >
                <option value="">{t("selectCharacter")}</option>
                {visible.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                    {candidate.currentOffice ? ` (${candidate.currentOffice})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={saving || !selectedId}
              className="rounded-lg bg-primary px-3.5 py-1.5 text-body-sm font-semibold text-primary-foreground disabled:opacity-50"
              onClick={() => void saveDelegation(selectedId)}
            >
              {saving ? t("saving") : t("assignDelegate")}
            </button>
            {authority.activeDelegation && (
              <button
                type="button"
                disabled={saving}
                className="rounded-lg border border-card-border bg-background px-3.5 py-1.5 text-body-sm font-medium text-foreground hover:bg-card-elevated disabled:opacity-50"
                onClick={() => void saveDelegation(null)}
              >
                {t("revokeDelegation")}
              </button>
            )}
          </div>

          {feedback && (
            <p role="status" className="text-body-sm font-medium text-success">
              {feedback}
            </p>
          )}
          {error && (
            <p role="alert" className="text-body-sm font-medium text-error">
              {error}
            </p>
          )}
        </div>
      </section>
    );
  }

  if (authority.isDelegate) {
    return (
      <section
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/35 bg-primary/5 px-5 py-3 text-body-sm"
        aria-label={t("delegatedAuthorityAria")}
      >
        <p className="text-foreground">
          <strong className="font-semibold">
            {t("delegatedWriterTitle", { noun: shortMeasureNoun })}
          </strong>{" "}
          {t("delegatedWriterDetail", {
            executive: executiveName ?? executiveTitle,
            measure: measureLabel,
            chamber: originChamberName,
          })}
        </p>
      </section>
    );
  }

  return (
    <section
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-card-border bg-card px-5 py-2.5 text-body-sm text-muted"
      aria-label={t("executiveNoticeAria")}
    >
      <p>
        <strong className="font-semibold text-foreground">{t("constitutionalDrafter")}</strong>{" "}
        {executiveName
          ? `${executiveTitle} ${executiveName}`
          : t("noSeatedExecutive", { executive: executiveTitle })}
        {authority.activeDelegation
          ? t("delegatedToNotice", {
              name: authority.activeDelegation.delegateName,
              turn: authority.activeDelegation.delegatedAtTurn,
            })
          : ""}
        {t("floorAmendmentsNotice", { chambers: chambersText })}
      </p>
    </section>
  );
}
