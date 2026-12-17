"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useGameClock } from "@/contexts/useGameClock";
import type { SupplyExpirationSummary } from "@/lib/appropriations/rules/amendments";

export function SupplyExpirationBanner({
  expiration,
  currentBillId,
  showDocketLink = true,
}: {
  expiration: SupplyExpirationSummary;
  currentBillId?: string;
  showDocketLink?: boolean;
}) {
  const t = useTranslations("appropriations.expiration");
  const clock = useGameClock();
  const liveTurn = Math.max(clock.currentTurn || 0, expiration.currentTurn);
  const expired =
    expiration.expired ||
    (!expiration.carryForwardOnLapse &&
      expiration.fundedThrough !== null &&
      liveTurn > expiration.fundedThrough);
  const turnsRemaining = expired
    ? 0
    : expiration.fundedThrough !== null
      ? Math.max(0, expiration.fundedThrough - liveTurn + 1)
      : expiration.turnsRemaining;
  const urgent = !expired && turnsRemaining !== null && turnsRemaining <= 24;
  const formattedClock =
    !expired && expiration.expiresOnTurn !== null && clock.currentTurn > 0
      ? clock.formatRemainingTurns(expiration.expiresOnTurn).text
      : null;

  const scopeAdj = expiration.scopeAdjective ?? "federal";
  const scopeAdjCap = scopeAdj.charAt(0).toUpperCase() + scopeAdj.slice(1);
  const measureLabel = expiration.measureLabel ?? "four-year omnibus";
  const measureCap = measureLabel.charAt(0).toUpperCase() + measureLabel.slice(1);
  const legislatureName = expiration.legislatureName ?? "Congress";
  const executiveTitle = expiration.executiveTitle ?? "President";
  const docketUrl = expiration.docketUrl ?? "/country/us/budget/appropriations";
  const activeChamberLabel =
    expiration.activeOmnibusChamberLabel ??
    (expiration.activeOmnibusChamber === "house"
      ? t("house")
      : expiration.activeOmnibusChamber === "senate"
        ? t("senate")
        : expiration.activeOmnibusChamber);

  const statusText = (() => {
    switch (expiration.status) {
      case "opening":
        return t("statusOpening", { scope: scopeAdj });
      case "funded":
        return t("statusFunded", { measure: measureCap });
      case "continuation":
        return t("statusContinuation");
      case "transition":
        return t("statusTransition");
      case "partial":
        return t("statusPartial", { scope: scopeAdj });
      case "shutdown":
        return t("statusShutdown", { scope: scopeAdjCap });
    }
  })();

  const containerTone = expired
    ? "border-error/45 bg-error/10"
    : urgent
      ? "border-warning/45 bg-warning/10"
      : "border-card-border bg-card";
  const accentBar = expired ? "bg-error" : urgent ? "bg-warning" : "bg-primary";
  const badgeTone = expired
    ? "border-error/40 bg-error/15 text-error"
    : urgent
      ? "border-warning/40 bg-warning/15 text-warning"
      : "border-primary/30 bg-primary/10 text-primary-ink";

  const showActiveBillLink =
    Boolean(expiration.activeOmnibusBillId) && expiration.activeOmnibusBillId !== currentBillId;

  const activeMeta = activeChamberLabel
    ? ` (${activeChamberLabel}${
        expiration.activeOmnibusRevision > 0 ? `, Rev ${expiration.activeOmnibusRevision}` : ""
      })`
    : "";

  return (
    <section
      aria-label={t("sectionAria", { scope: scopeAdjCap })}
      className={`overflow-hidden rounded-xl border shadow-card ${containerTone}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden className={`h-8 w-[3px] shrink-0 rounded-full ${accentBar}`} />
          <div className="min-w-0 space-y-0.5">
            <p className="text-body-sm font-semibold uppercase tracking-wider text-muted">
              {t("eyebrow", { scope: scopeAdjCap })}
            </p>
            <h2 className="text-body font-semibold text-foreground">{statusText}</h2>
          </div>
        </div>
        <div
          className={`shrink-0 rounded-lg border px-3 py-1.5 font-mono text-body-sm font-semibold tabular-nums ${badgeTone}`}
        >
          {expired
            ? t("expiredBadge")
            : turnsRemaining !== null && expiration.expiresOnTurn !== null
              ? t(expiration.carryForwardOnLapse ? "renewalBadge" : "expiresBadge", {
                  turn: expiration.expiresOnTurn,
                  remaining: formattedClock ?? t("turnsLeft", { count: turnsRemaining }),
                })
              : t("noExpiration")}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-card-border/70 bg-card/50 px-5 py-2.5 text-body-sm text-muted">
        <p className="min-w-0 flex-1">
          {expiration.carryForwardOnLapse
            ? t("protectedDetail", { executive: executiveTitle, legislature: legislatureName })
            : expired
              ? t("expiredDetail", {
                  scope: scopeAdj,
                  legislature: legislatureName,
                  measure: measureLabel,
                  executive: executiveTitle,
                })
              : expiration.fundedThrough !== null
                ? t("fundedDetail", {
                    through: expiration.fundedThrough,
                    measure: measureLabel,
                    expiresOn: expiration.expiresOnTurn ?? expiration.fundedThrough + 1,
                    scope: scopeAdj,
                  })
                : t("activeDetail")}
        </p>

        {(showActiveBillLink || showDocketLink) && (
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            {showActiveBillLink && expiration.activeOmnibusBillId && (
              <Link
                href={`/congress/bills/${expiration.activeOmnibusBillId}`}
                className="font-semibold text-primary-ink underline underline-offset-2"
              >
                {expiration.measureLabel?.toLowerCase().includes("omnibus") ||
                !expiration.measureLabel
                  ? t("viewActiveOmnibus", {
                      title: expiration.activeOmnibusTitle ?? measureLabel,
                      meta: activeMeta,
                    })
                  : t("viewActiveBudgetBill", {
                      title: expiration.activeOmnibusTitle ?? measureLabel,
                      meta: activeMeta,
                    })}
              </Link>
            )}
            {showDocketLink && (
              <Link
                href={docketUrl}
                className="rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground"
              >
                {t("openDocket", { scope: scopeAdj })}
              </Link>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
