"use client";

import { useEffect, useState } from "react";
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
      ? `${budgetProfile.originChamberShortName} or ${budgetProfile.upperChamberShortName}`
      : budgetProfile.originChamberShortName
    : "House or Senate";
  const headingLabel =
    executiveTitle === "President"
      ? "Presidential drafting authority"
      : `${executiveTitle} drafting authority`;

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
        throw new Error(apiErrorText(body, "Could not update budget drafting delegation."));
      }
      setFeedback(
        body.delegation
          ? `Delegated ${shortMeasureNoun} drafting to ${body.delegation.delegateName}.`
          : `Delegation cleared. Only you can draft and introduce the ${measureLabel}.`
      );
      setSelectedId(body.delegation?.delegateCharacterId ?? "");
      onUpdated?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update delegation.");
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
        aria-label={`${executiveTitle} drafting delegation`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border px-5 py-3">
          <div className="flex items-center gap-2.5">
            <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-primary" />
            <h2 className="text-body font-semibold text-foreground">{headingLabel}</h2>
          </div>
          <span className="text-body-sm text-muted">
            Current delegate:{" "}
            <strong className="font-semibold text-foreground">
              {authority.activeDelegation
                ? `${authority.activeDelegation.delegateName} (turn ${authority.activeDelegation.delegatedAtTurn})`
                : `None (${executiveTitle} drafting directly)`}
            </strong>
          </span>
        </div>

        <div className="space-y-3 px-5 py-3.5">
          <p className="text-body-sm text-muted">
            As {executiveTitle}, you write and introduce the {measureLabel} into the{" "}
            {originChamberName}, or delegate another {countryLabel} player character to write and
            introduce it on your behalf. You retain drafting access even while a delegate is
            assigned.
          </p>

          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-body-sm font-medium text-muted">
              Filter {countryLabel} players
              <input
                type="search"
                className={control}
                placeholder="Search by character name or office"
                value={search}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.preventDefault();
                }}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label className="flex min-w-[14rem] flex-1 flex-col gap-1 text-body-sm font-medium text-muted">
              Delegate {shortMeasureNoun} writer
              <select
                aria-label="Delegate omnibus writer"
                className={control}
                disabled={saving || loadingCandidates}
                value={selectedId}
                onChange={(event) => setSelectedId(event.target.value)}
              >
                <option value="">Select a character...</option>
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
              {saving ? "Saving..." : "Assign delegate"}
            </button>
            {authority.activeDelegation && (
              <button
                type="button"
                disabled={saving}
                className="rounded-lg border border-card-border bg-background px-3.5 py-1.5 text-body-sm font-medium text-foreground hover:bg-card-elevated disabled:opacity-50"
                onClick={() => void saveDelegation(null)}
              >
                Revoke delegation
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
        aria-label="Delegated drafting authority"
      >
        <p className="text-foreground">
          <strong className="font-semibold">Delegated {shortMeasureNoun} writer:</strong>{" "}
          {executiveName ?? `The ${executiveTitle}`} designated you to write and introduce the{" "}
          {measureLabel} into the {originChamberName}.
        </p>
      </section>
    );
  }

  return (
    <section
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-card-border bg-card px-5 py-2.5 text-body-sm text-muted"
      aria-label="Executive drafting notice"
    >
      <p>
        <strong className="font-semibold text-foreground">Constitutional drafter:</strong>{" "}
        {executiveName ? `${executiveTitle} ${executiveName}` : `No seated human ${executiveTitle}`}
        {authority.activeDelegation
          ? ` (delegated to ${authority.activeDelegation.delegateName} on turn ${authority.activeDelegation.delegatedAtTurn})`
          : ""}
        . Floor spending amendments are permitted once the bill reaches {chambersText} voting.
      </p>
    </section>
  );
}
