"use client";

import { useState } from "react";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatCount, formatScore } from "@/lib/ui/numbers";
import {
  CROSS_COUNTRY_RELOCATION_MULTIPLIER,
  RELOCATION_COST_FRACTION,
} from "@/lib/constants/corporationsClient";
import { type CountryId } from "@/lib/constants/countriesCore";
import { useCountryDisplayName, useEnabledCountries } from "@/contexts/RegisteredCountriesContext";
import { sortByRegionLabel } from "@/lib/regionOptions";
import type { CorporationDetail } from "./CorporationPageTypes";

interface MinorityBuyoutQuotePayload {
  eligible: boolean;
  reason: string | null;
  minorityShares: number;
  totalShares: number;
  parentOwnershipPct: number;
  premiumRate: number;
  priceBasis: "market" | "bankNav" | "assetValue";
  unitPriceSubLocal: number;
  totalCostParentLocal: number;
  parentLiquidCapitalLocal: number;
  parentCurrency: string;
  subCurrency: string;
  affordable: boolean;
}

interface StateOption {
  id: string;
  name: string;
  countryId?: string;
}

interface SubsidiaryOwnerToolsProps {
  corporation: CorporationDetail;
  onChanged: () => void;
}

export function SubsidiaryOwnerTools({ corporation, onChanged }: SubsidiaryOwnerToolsProps) {
  const enabledCountries = useEnabledCountries();
  const resolveCountryName = useCountryDisplayName();
  const countryOptions: CountryId[] =
    enabledCountries.length > 0 ? enabledCountries : [(corporation.countryId ?? "US") as CountryId];
  const parent = corporation.parentCorporation;
  const parentApproval = corporation.listingParentApproval;
  const canApproveListing = Boolean(parentApproval?.canApprove);
  const canBuyoutMinority =
    Boolean(parent) &&
    (parent?.ownershipPct ?? 0) > 50 &&
    (parent?.ownershipPct ?? 100) < 100 &&
    (corporation.canManageAsParent || corporation.canFormalizeAsSubsidiary);

  const [buyoutOpen, setBuyoutOpen] = useState(false);
  const [buyoutLoading, setBuyoutLoading] = useState(false);
  const [buyoutExecuting, setBuyoutExecuting] = useState(false);
  const [buyoutQuote, setBuyoutQuote] = useState<MinorityBuyoutQuotePayload | null>(null);
  const [buyoutError, setBuyoutError] = useState("");
  const [buyoutSuccess, setBuyoutSuccess] = useState("");
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState("");

  async function updateListingApproval(approved: boolean) {
    setApprovalBusy(true);
    setApprovalError("");
    try {
      const res = await fetch(`/api/corporations/${corporation._id}/listing-parent-approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setApprovalError(apiErrorText(data, "Could not update the listing approval."));
        return;
      }
      onChanged();
    } catch {
      setApprovalError("Network error while updating the listing approval.");
    } finally {
      setApprovalBusy(false);
    }
  }

  const [relocateOpen, setRelocateOpen] = useState(false);
  const [targetCountry, setTargetCountry] = useState<string>(corporation.countryId ?? "US");
  const [targetStateId, setTargetStateId] = useState("");
  const [stateOptions, setStateOptions] = useState<StateOption[]>([]);
  const [statesLoading, setStatesLoading] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "bond">("cash");
  const [relocating, setRelocating] = useState(false);
  const [relocateError, setRelocateError] = useState("");
  const [relocateSuccess, setRelocateSuccess] = useState("");

  async function loadBuyoutPreview() {
    setBuyoutOpen(true);
    setBuyoutLoading(true);
    setBuyoutError("");
    setBuyoutSuccess("");
    try {
      const res = await fetch(`/api/corporations/${corporation._id}/subsidiary/minority-buyout`);
      const data = (await res.json()) as {
        quote?: MinorityBuyoutQuotePayload;
        error?: string;
      };
      if (!res.ok || !data.quote) {
        setBuyoutQuote(null);
        setBuyoutError(apiErrorText(data, "Could not load minority buyout quote."));
        return;
      }
      setBuyoutQuote(data.quote);
    } catch {
      setBuyoutError("Network error while loading buyout quote.");
    } finally {
      setBuyoutLoading(false);
    }
  }

  async function executeBuyout() {
    if (!buyoutQuote || !buyoutQuote.eligible || !buyoutQuote.affordable) return;
    setBuyoutExecuting(true);
    setBuyoutError("");
    try {
      const res = await fetch(`/api/corporations/${corporation._id}/subsidiary/minority-buyout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as {
        error?: string;
        minoritySharesBought?: number;
        paidParentLocal?: number;
        parentCurrency?: string;
      };
      if (!res.ok) {
        setBuyoutError(apiErrorText(data, "Minority buyout failed."));
        return;
      }
      setBuyoutSuccess(
        `Bought out ${formatCount(data.minoritySharesBought ?? buyoutQuote.minorityShares)} minority shares for ${formatCount(data.paidParentLocal ?? buyoutQuote.totalCostParentLocal)} ${data.parentCurrency ?? buyoutQuote.parentCurrency}. Subsidiary is now 100% wholly owned.`
      );
      setBuyoutQuote(null);
      onChanged();
    } catch {
      setBuyoutError("Network error while executing buyout.");
    } finally {
      setBuyoutExecuting(false);
    }
  }

  async function fetchCountryStates(countryCode: string) {
    setStatesLoading(true);
    setRelocateError("");
    try {
      const res = await fetch(`/api/country/${countryCode.toLowerCase()}/states`);
      const data = (await res.json()) as { states?: StateOption[] };
      const rows = Array.isArray(data.states) ? data.states : [];
      const filtered =
        countryCode === corporation.countryId
          ? rows.filter((s) => s.id !== corporation.headquartersState)
          : rows;
      const sorted = sortByRegionLabel(filtered, (s) => s.name);
      setStateOptions(sorted);
      setTargetStateId(sorted[0]?.id ?? "");
    } catch {
      setStateOptions([]);
      setRelocateError("Could not load destination regions.");
    } finally {
      setStatesLoading(false);
    }
  }

  function toggleRelocatePanel() {
    const nextOpen = !relocateOpen;
    setRelocateOpen(nextOpen);
    if (nextOpen) {
      void fetchCountryStates(targetCountry);
    }
  }

  function handleCountryChange(nextCountry: string) {
    setTargetCountry(nextCountry);
    void fetchCountryStates(nextCountry);
  }

  async function executeRelocation() {
    if (!targetStateId) return;
    setRelocating(true);
    setRelocateError("");
    setRelocateSuccess("");
    try {
      const res = await fetch(`/api/corporations/${corporation._id}/subsidiary/relocate-hq`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetCountryId: targetCountry,
          targetStateId,
          paymentMethod,
        }),
      });
      const data = (await res.json()) as { error?: string; message?: string };
      if (!res.ok) {
        setRelocateError(apiErrorText(data, "Subsidiary HQ relocation failed."));
        return;
      }
      setRelocateSuccess(data.message ?? "Subsidiary headquarters relocated.");
      setRelocateOpen(false);
      onChanged();
    } catch {
      setRelocateError("Network error while relocating headquarters.");
    } finally {
      setRelocating(false);
    }
  }

  const marketCapEstimate = Math.round(
    (corporation.sharePrice ?? 0) * (corporation.totalShares ?? 0)
  );
  const crossCountry = targetCountry !== corporation.countryId;
  const estRelocationCost = Math.round(
    marketCapEstimate *
      RELOCATION_COST_FRACTION *
      (crossCountry ? CROSS_COUNTRY_RELOCATION_MULTIPLIER : 1)
  );

  if (!canBuyoutMinority && !corporation.canManageAsParent && !canApproveListing) return null;

  return (
    <div className="space-y-3 border-t border-card-border pt-3">
      {canApproveListing && parent && parentApproval && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-body-sm font-semibold text-foreground">Approve public listing</h4>
              <p className="text-body-sm text-muted">
                {parent.name} holds {parent.ownershipPct}% of {corporation.name}&apos;s voting power
                and is its only non-CEO shareholder. Approving lets {corporation.name}&apos;s CEO
                take it public, which will dilute {parent.name}&apos;s stake.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void updateListingApproval(!parentApproval.approved)}
              disabled={approvalBusy}
              className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {approvalBusy
                ? "Saving…"
                : parentApproval.approved
                  ? "Withdraw approval"
                  : "Approve listing"}
            </button>
          </div>
          <p className="text-body-sm text-muted">
            {parentApproval.approved
              ? `Approved on turn ${parentApproval.approvedAtTurn ?? "?"}. The approval stops counting if ${parent.name} loses majority control, another non-CEO shareholder appears, or ${parent.name} changes CEO.`
              : `The listing stays blocked until ${parent.name}'s CEO approves it here. Approval stops counting if another non-CEO shareholder appears or ${parent.name} changes CEO.`}
          </p>
          {approvalError && <p className="text-body-sm text-error">{approvalError}</p>}
        </div>
      )}
      {canBuyoutMinority && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-body-sm font-semibold text-foreground">
                Minority squeeze-out (100% buyout)
              </h4>
              <p className="text-body-sm text-muted">
                Buy out remaining minority shares and float at the statutory buyout price to make{" "}
                {corporation.name} wholly owned and private.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadBuyoutPreview()}
              disabled={buyoutLoading || buyoutExecuting}
              className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {buyoutLoading ? "Quoting…" : "Buy out minority (100%)"}
            </button>
          </div>

          {buyoutOpen && buyoutQuote && (
            <div className="space-y-2 rounded-lg border border-card-border bg-card-elevated/50 p-3 text-body-sm">
              <div className="grid gap-1 sm:grid-cols-2">
                <div>
                  <span className="text-muted">Minority shares:</span>{" "}
                  <span className="font-mono font-medium">
                    {formatCount(buyoutQuote.minorityShares)} /{" "}
                    {formatCount(buyoutQuote.totalShares)}
                  </span>
                </div>
                <div>
                  <span className="text-muted">Statutory buyout price:</span>{" "}
                  <span className="font-mono font-medium">
                    {formatScore(buyoutQuote.unitPriceSubLocal, 2)} {buyoutQuote.subCurrency}/sh (
                    {buyoutQuote.priceBasis === "bankNav"
                      ? "bank NAV floor"
                      : buyoutQuote.priceBasis === "assetValue"
                        ? "asset floor"
                        : `+${Math.round(buyoutQuote.premiumRate * 100)}% premium`}
                    )
                  </span>
                </div>
                <div>
                  <span className="text-muted">Total parent cost:</span>{" "}
                  <span className="font-mono font-semibold text-foreground">
                    {formatCount(buyoutQuote.totalCostParentLocal)} {buyoutQuote.parentCurrency}
                  </span>
                </div>
                <div>
                  <span className="text-muted">Parent treasury:</span>{" "}
                  <span
                    className={`font-mono font-medium ${buyoutQuote.affordable ? "text-success" : "text-error"}`}
                  >
                    {formatCount(buyoutQuote.parentLiquidCapitalLocal)} {buyoutQuote.parentCurrency}
                  </span>
                </div>
              </div>
              {buyoutQuote.reason && <p className="text-error">{buyoutQuote.reason}</p>}
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={!buyoutQuote.eligible || !buyoutQuote.affordable || buyoutExecuting}
                  onClick={() => void executeBuyout()}
                  className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {buyoutExecuting ? "Settling buyout…" : "Confirm 100% buyout"}
                </button>
                <button
                  type="button"
                  onClick={() => setBuyoutOpen(false)}
                  className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-2.5 text-body-sm font-medium text-foreground hover:bg-card-elevated"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {buyoutError && <p className="text-body-sm text-error">{buyoutError}</p>}
          {buyoutSuccess && <p className="text-body-sm text-success">{buyoutSuccess}</p>}
        </div>
      )}

      {corporation.canManageAsParent && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-body-sm font-semibold text-foreground">
                Relocate subsidiary headquarters
              </h4>
              <p className="text-body-sm text-muted">
                Move this subsidiary&apos;s HQ country or region under parent control (7% of market
                cap in-country, 14% cross-country).
              </p>
            </div>
            <button
              type="button"
              onClick={toggleRelocatePanel}
              className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-2.5 text-body-sm font-medium text-foreground hover:bg-card-elevated"
            >
              {relocateOpen ? "Close relocation" : "Relocate subsidiary HQ"}
            </button>
          </div>

          {relocateOpen && (
            <div className="space-y-2.5 rounded-lg border border-card-border bg-card-elevated/50 p-3 text-body-sm">
              <div className="grid gap-2 sm:grid-cols-3">
                <label className="flex flex-col gap-1">
                  <span className="text-body-sm text-muted">Destination country</span>
                  <select
                    aria-label="Destination country"
                    value={targetCountry}
                    onChange={(e) => handleCountryChange(e.target.value)}
                    className="h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground"
                  >
                    {countryOptions.map((code) => (
                      <option key={code} value={code}>
                        {resolveCountryName(code)} ({code})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-body-sm text-muted">Destination region</span>
                  <select
                    aria-label="Destination region"
                    value={targetStateId}
                    onChange={(e) => setTargetStateId(e.target.value)}
                    disabled={statesLoading || stateOptions.length === 0}
                    className="h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground disabled:opacity-50"
                  >
                    {statesLoading ? (
                      <option value="">Loading regions…</option>
                    ) : stateOptions.length === 0 ? (
                      <option value="">No available regions</option>
                    ) : (
                      stateOptions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-body-sm text-muted">Funding method</span>
                  <select
                    aria-label="Funding method"
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as "cash" | "bond")}
                    className="h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground"
                  >
                    <option value="cash">Subsidiary cash</option>
                    <option value="bond">7-year relocation bond</option>
                  </select>
                </label>
              </div>
              <p className="text-body-sm text-muted">
                Estimated fee:{" "}
                <span className="font-mono font-medium text-foreground">
                  {formatCount(estRelocationCost)} {corporation.liquidCurrencyCode ?? "USD"}
                </span>{" "}
                ({crossCountry ? "14% cross-country" : "7% domestic"}).
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={relocating || !targetStateId}
                  onClick={() => void executeRelocation()}
                  className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {relocating ? "Relocating…" : "Confirm HQ relocation"}
                </button>
              </div>
            </div>
          )}
          {relocateError && <p className="text-body-sm text-error">{relocateError}</p>}
          {relocateSuccess && <p className="text-body-sm text-success">{relocateSuccess}</p>}
        </div>
      )}
    </div>
  );
}
