"use client";

import Link from "next/link";
import { useGameClock } from "@/contexts/useGameClock";
import type { SupplyExpirationSummary } from "@/lib/appropriations/rules/amendments";

function statusDescription(
  status: SupplyExpirationSummary["status"],
  scopeAdjective: string,
  measureLabel: string
): string {
  const scopeCap = scopeAdjective.charAt(0).toUpperCase() + scopeAdjective.slice(1);
  switch (status) {
    case "opening":
      return `Opening ${scopeAdjective} funding in force`;
    case "funded":
      return `${measureLabel.charAt(0).toUpperCase() + measureLabel.slice(1)} funding in force`;
    case "continuation":
      return "Temporary continuation funding in force";
    case "transition":
      return "Post-election transition funding in force";
    case "partial":
      return `Partial ${scopeAdjective} shutdown in effect`;
    case "shutdown":
      return `${scopeCap} budget expired, government shutdown in effect`;
  }
}

export function SupplyExpirationBanner({
  expiration,
  currentBillId,
  showDocketLink = true,
}: {
  expiration: SupplyExpirationSummary;
  currentBillId?: string;
  showDocketLink?: boolean;
}) {
  const clock = useGameClock();
  const liveTurn = Math.max(clock.currentTurn || 0, expiration.currentTurn);
  const expired =
    expiration.expired ||
    (expiration.fundedThrough !== null && liveTurn > expiration.fundedThrough);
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
  const legislatureName = expiration.legislatureName ?? "Congress";
  const executiveTitle = expiration.executiveTitle ?? "President";
  const docketUrl = expiration.docketUrl ?? "/country/us/budget/appropriations";
  const activeChamberLabel =
    expiration.activeOmnibusChamberLabel ??
    (expiration.activeOmnibusChamber === "house"
      ? "House"
      : expiration.activeOmnibusChamber === "senate"
        ? "Senate"
        : expiration.activeOmnibusChamber);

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

  return (
    <section
      aria-label={`${scopeAdjCap} budget expiration timer`}
      className={`overflow-hidden rounded-xl border shadow-card ${containerTone}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden className={`h-8 w-[3px] shrink-0 rounded-full ${accentBar}`} />
          <div className="min-w-0 space-y-0.5">
            <p className="text-body-sm font-semibold uppercase tracking-wider text-muted">
              {scopeAdjCap} budget expiration timer
            </p>
            <h2 className="text-body font-semibold text-foreground">
              {statusDescription(expiration.status, scopeAdj, measureLabel)}
            </h2>
          </div>
        </div>
        <div
          className={`shrink-0 rounded-lg border px-3 py-1.5 font-mono text-body-sm font-semibold tabular-nums ${badgeTone}`}
        >
          {expired
            ? "Expired (shutdown active)"
            : turnsRemaining !== null && expiration.expiresOnTurn !== null
              ? `Expires turn ${expiration.expiresOnTurn} · ${
                  formattedClock ??
                  `${turnsRemaining} ${turnsRemaining === 1 ? "turn" : "turns"} left`
                }`
              : "No expiration scheduled"}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-card-border/70 bg-card/50 px-5 py-2.5 text-body-sm text-muted">
        <p className="min-w-0 flex-1">
          {expired
            ? `Discretionary ${scopeAdj} programs are halted until ${legislatureName} enacts a ${measureLabel} or temporary continuation bill (drafted by the ${executiveTitle} or a delegate).`
            : expiration.fundedThrough !== null
              ? `Previously approved spending levels remain in effect through turn ${expiration.fundedThrough}. If no replacement ${measureLabel} is enacted before turn ${expiration.expiresOnTurn}, a ${scopeAdj} shutdown begins.`
              : "Current spending levels remain active."}
        </p>

        {(showActiveBillLink || showDocketLink) && (
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            {showActiveBillLink && expiration.activeOmnibusBillId && (
              <Link
                href={`/congress/bills/${expiration.activeOmnibusBillId}`}
                className="font-semibold text-primary-ink underline underline-offset-2"
              >
                View active{" "}
                {expiration.measureLabel?.toLowerCase().includes("omnibus") ||
                !expiration.measureLabel
                  ? "omnibus"
                  : "budget bill"}
                : {expiration.activeOmnibusTitle ?? measureLabel}
                {activeChamberLabel ? ` (${activeChamberLabel}` : ""}
                {expiration.activeOmnibusRevision > 0
                  ? `, Rev ${expiration.activeOmnibusRevision}`
                  : ""}
                {activeChamberLabel ? ")" : ""}
              </Link>
            )}
            {showDocketLink && (
              <Link
                href={docketUrl}
                className="font-semibold text-primary-ink underline underline-offset-2"
              >
                Open {scopeAdj} budget docket
              </Link>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
