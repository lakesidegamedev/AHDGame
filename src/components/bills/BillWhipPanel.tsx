"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useToast } from "@/contexts/ToastContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { BillWhipPanelData } from "@/lib/congress/billWhipPanelData";
import { partyApiUrl, partyUrl } from "@/lib/urls";
import { apiErrorText } from "@/lib/errors/catalog";
import { toneBg, toneBorder, toneText } from "@/lib/ui/tone";

interface BillWhipPanelProps {
  billId: string;
  countryId: CountryId;
  status: string;
  whipPanel: BillWhipPanelData | null;
  onWhipIssued: () => Promise<void> | void;
}

type WhipAudience = "character" | "npp";

const ACTIONABLE_STATUSES = new Set([
  "active",
  "active_other",
  "active_both",
  "veto_override",
  "override_shugiin",
]);

function summarizeWhips(
  existingWhips: Array<{
    direction: string;
    attemptNumber: number;
    issuedByRole?: string;
    amendmentRevision?: number;
  }>
): string {
  return existingWhips
    .slice()
    .sort((left, right) => left.attemptNumber - right.attemptNumber)
    .map((whip) => {
      const base = whip.issuedByRole
        ? `${whip.direction.toUpperCase()} by ${whip.issuedByRole}`
        : whip.direction.toUpperCase();
      return whip.amendmentRevision !== undefined
        ? `${base} (Amendment #${whip.amendmentRevision})`
        : base;
    })
    .join(", ");
}

export function BillWhipPanel({
  billId,
  countryId,
  status,
  whipPanel,
  onWhipIssued,
}: BillWhipPanelProps) {
  const { showToast } = useToast();
  const t = useTranslations("parties.whips");
  const [audience, setAudience] = useState<WhipAudience>("character");
  const [whippingId, setWhippingId] = useState<string | null>(null);

  const postBillWhip = async (
    chamberKey: string,
    direction: "for" | "against",
    targetAudience: WhipAudience
  ) => {
    if (!whipPanel) return;

    const busyKey = `${targetAudience}:${chamberKey}:${direction}`;
    setWhippingId(busyKey);

    try {
      const res = await fetch(`${partyApiUrl(countryId, whipPanel.party.id)}/whip`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audience: targetAudience,
          mode: targetAudience === "character" ? "soft" : "hard",
          targetType: "bill",
          targetId: billId,
          chamber: chamberKey,
          direction,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        showToast(apiErrorText(data, "Failed to issue whip"), "error");
        return;
      }

      showToast(data.message, "success");
      await onWhipIssued();
    } catch {
      showToast("Network error", "error");
    } finally {
      setWhippingId(null);
    }
  };

  if (!ACTIONABLE_STATUSES.has(status) || !whipPanel || whipPanel.chambers.length === 0) {
    return null;
  }

  const maxAttempts = audience === "character" ? 1 : 2;

  return (
    <div className="rounded-xl border border-card-border bg-card p-5 shadow-card space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-body-lg font-semibold">Whip panel</h3>
          <p className="text-body-sm text-muted">{t("billPlayerWhipExplanation")}</p>
        </div>
        <Link
          href={partyUrl(countryId, whipPanel.party.id)}
          className="rounded-full border border-card-border px-3 py-1 text-body-sm font-medium text-primary hover:bg-primary/10 transition-colors"
        >
          {whipPanel.party.name}
        </Link>
      </div>

      <div role="tablist" className="flex gap-1 border-b border-card-border">
        <button
          type="button"
          role="tab"
          aria-selected={audience === "character"}
          onClick={() => setAudience("character")}
          className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2 text-body font-medium transition-colors ${
            audience === "character"
              ? "border-primary text-foreground"
              : "border-transparent text-muted hover:border-card-border hover:text-foreground"
          }`}
        >
          Player whip
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={audience === "npp"}
          onClick={() => setAudience("npp")}
          className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2 text-body font-medium transition-colors ${
            audience === "npp"
              ? "border-primary text-foreground"
              : "border-transparent text-muted hover:border-card-border hover:text-foreground"
          }`}
        >
          NPP whip
        </button>
      </div>

      <div className="space-y-3">
        {whipPanel.chambers.map((chamber) => {
          const whip = audience === "character" ? chamber.playerWhip : chamber.nppWhip;
          const busyFor = `${audience}:${chamber.chamberKey}:for`;
          const busyAgainst = `${audience}:${chamber.chamberKey}:against`;
          const directionSummary = summarizeWhips(whip.existingWhips);

          return (
            <div
              key={chamber.chamberKey}
              className="rounded-lg border border-card-border bg-background p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="text-body font-medium text-foreground">
                    {chamber.chamberLabel}
                  </div>
                  <div className="text-body-sm text-muted">
                    Whips issued: {whip.existingWhips.length}/{maxAttempts}
                    {directionSummary ? ` - ${directionSummary}` : " - none yet"}
                  </div>
                </div>
                {!whip.canWhip && (
                  <span className="rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted uppercase tracking-wide">
                    Limit reached
                  </span>
                )}
              </div>

              {audience === "npp" && chamber.nppWhipOutlook && (
                <div className="rounded-md border border-card-border bg-card/60 p-3 space-y-2 text-caption">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      NPP compliance outlook ({chamber.nppWhipOutlook.nppCount} seated)
                    </span>
                    {chamber.nppWhipOutlook.wingDivergentCount > 0 && (
                      <span
                        className={`rounded-full border px-2 py-0.5 font-medium ${toneBorder("warning")} ${toneBg("warning")} ${toneText("warning")}`}
                      >
                        {chamber.nppWhipOutlook.wingDivergentCount} divergent wing
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="rounded border border-card-border/70 bg-background/60 px-2.5 py-1.5">
                      <span className="font-medium text-foreground">Whip FOR: </span>
                      <span className={toneText("gain")}>
                        {chamber.nppWhipOutlook.forLikely} likely
                      </span>
                      {chamber.nppWhipOutlook.forResistant > 0 && (
                        <>
                          {" / "}
                          <span className={toneText("loss")}>
                            {chamber.nppWhipOutlook.forResistant} resistant
                          </span>
                        </>
                      )}
                      {chamber.nppWhipOutlook.topForReason && (
                        <p className="text-muted mt-0.5">{chamber.nppWhipOutlook.topForReason}</p>
                      )}
                    </div>
                    <div className="rounded border border-card-border/70 bg-background/60 px-2.5 py-1.5">
                      <span className="font-medium text-foreground">Whip AGAINST: </span>
                      <span className={toneText("gain")}>
                        {chamber.nppWhipOutlook.againstLikely} likely
                      </span>
                      {chamber.nppWhipOutlook.againstResistant > 0 && (
                        <>
                          {" / "}
                          <span className={toneText("loss")}>
                            {chamber.nppWhipOutlook.againstResistant} resistant
                          </span>
                        </>
                      )}
                      {chamber.nppWhipOutlook.topAgainstReason && (
                        <p className="text-muted mt-0.5">
                          {chamber.nppWhipOutlook.topAgainstReason}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => postBillWhip(chamber.chamberKey, "for", audience)}
                  disabled={!whip.canWhip || whippingId === busyFor || whippingId === busyAgainst}
                  title={!whip.canWhip ? "Maximum whip attempts reached" : undefined}
                  className="px-3 py-1.5 text-body-sm font-medium rounded-md border border-card-border bg-card hover:bg-card-elevated transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {whippingId === busyFor ? "Issuing..." : "Whip FOR"}
                </button>
                <button
                  type="button"
                  onClick={() => postBillWhip(chamber.chamberKey, "against", audience)}
                  disabled={!whip.canWhip || whippingId === busyFor || whippingId === busyAgainst}
                  title={!whip.canWhip ? "Maximum whip attempts reached" : undefined}
                  className="px-3 py-1.5 text-body-sm font-medium rounded-md border border-card-border bg-card hover:bg-card-elevated transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {whippingId === busyAgainst ? "Issuing..." : "Whip AGAINST"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
