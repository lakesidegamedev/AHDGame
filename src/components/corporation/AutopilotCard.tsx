"use client";

import { useState } from "react";
import { formatMoney } from "@/lib/ui/numbers";
import { AUTOPILOT_ADVISORY_COPY } from "@/lib/corporations/autopilot";
import {
  AUTOPILOT_CAPEX_CASH_SHARE,
  AUTOPILOT_GROWTH_STEP_OF_RUN,
} from "@/lib/corporations/rules/autopilotReinvest";
import type { CorpTabId, CorporationDetail } from "./CorporationPageTypes";
import { DenseSection, InlineStatus, SmallButton } from "./dense/DenseKit";
import { CeoPayCard } from "./ceo/CeoPayCard";
import { OperatorPolicyCard } from "./ceo/OperatorPolicyCard";

const CAPEX_PERCENT = Math.round(AUTOPILOT_CAPEX_CASH_SHARE * 100);
const STEP_PERCENT = Math.round(AUTOPILOT_GROWTH_STEP_OF_RUN * 100);

/**
 * Owner switch for autopilot, and the moves autopilot recommends but leaves to
 * the owner. Rendered for the sitting CEO only; hidden while a caretaker runs
 * the corporation, since the caretaker already makes every decision.
 */
export function AutopilotCard({
  corporation,
  corpId,
  onTabChange,
  onRefresh,
}: {
  corporation: CorporationDetail;
  corpId: string;
  onTabChange: (tab: CorpTabId) => void;
  onRefresh?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [quote, setQuote] = useState<{
    id: string;
    totalCostLocal: number;
    starterUnits: number;
    buildTurns: number;
  } | null>(null);

  if (corporation.ceoVacant || !corporation.ceoCharacterId) return null;
  if (corporation.countryOwnerId || corporation.isNationalized) return null;

  const autopilot = corporation.autopilot ?? null;
  const on = autopilot != null;

  async function toggle() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/corporations/${corpId}/autopilot`, {
        method: on ? "DELETE" : "POST",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not change autopilot");
      setConfirming(false);
      onRefresh?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  async function answerProposal(
    proposal: import("@/lib/db/types/corporation").CorpAutopilotProposal,
    approve: boolean,
    review = false
  ) {
    setBusy(true);
    setError("");
    try {
      const path = approve
        ? proposal.kind === "found"
          ? "sectors"
          : "dividends"
        : "autopilot/proposals";
      const body = !approve
        ? { kind: proposal.kind, id: proposal.id }
        : proposal.kind === "found"
          ? {
              stateId: proposal.stateId,
              sectorType: proposal.sectorType,
              ...(proposal.strategyId ? { strategyId: proposal.strategyId } : {}),
              ...(review
                ? { preview: true }
                : {
                    maximumCostLocal: quote?.totalCostLocal,
                    quotedStarterUnits: quote?.starterUnits,
                    quotedBuildTurns: quote?.buildTurns,
                  }),
              autopilotProposalId: proposal.id,
            }
          : { dividendRate: proposal.rate, autopilotProposalId: proposal.id };
      const res = await fetch(`/api/corporations/${corpId}/${path}`, {
        method: approve ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as {
        error?: string;
        totalCostLocal?: number;
        starterUnits?: number;
        buildTurns?: number;
      };
      if (!res.ok) throw new Error(data.error ?? "Could not update proposal");
      if (review) {
        if (
          typeof data.totalCostLocal !== "number" ||
          !Number.isFinite(data.totalCostLocal) ||
          typeof data.starterUnits !== "number" ||
          !Number.isFinite(data.starterUnits) ||
          typeof data.buildTurns !== "number" ||
          !Number.isFinite(data.buildTurns)
        )
          throw new Error("Could not load a current quote");
        setQuote({
          id: proposal.id,
          totalCostLocal: data.totalCostLocal,
          starterUnits: data.starterUnits,
          buildTurns: data.buildTurns,
        });
      } else {
        setQuote(null);
        onRefresh?.();
      }
    } catch (cause) {
      setQuote(null);
      setError(
        cause instanceof Error
          ? `${cause.message} You can reject this proposal and wait for another.`
          : "Network error"
      );
    } finally {
      setBusy(false);
    }
  }
  const proposals = Object.values(autopilot?.proposals ?? {}).filter(
    (proposal): proposal is import("@/lib/db/types/corporation").CorpAutopilotProposal => !!proposal
  );

  return (
    <DenseSection
      id="autopilot"
      title="Autopilot"
      meta={on ? "On" : "Off"}
      actions={
        confirming && !on ? undefined : (
          <SmallButton
            tone={on ? "default" : "primary"}
            onClick={on ? toggle : () => setConfirming(true)}
            disabled={busy}
          >
            {busy ? "Saving" : on ? "Turn off" : "Turn on"}
          </SmallButton>
        )
      }
    >
      <div className="space-y-2 py-1">
        <p className="text-body-sm text-muted">
          {on
            ? "Autopilot sets budgets and dividends each turn, grows plants that sell in small steps once the extra capacity should pay for itself, reduces active capacity at demand-limited plants that lose money, restores it when buyers return, and opens new plants when it has cash to spare. It never sells the plant or its paid capacity. It may adjust active capacity at eligible plants, so a hand-set level there may change next turn. Everything else still works as normal."
            : "Let the corporation run itself. Autopilot sets budgets and dividends, grows plants that sell, reduces active capacity at demand-limited plants that lose money, restores it when buyers return, and opens new plants when it has cash to spare. It never sells the plant or its paid capacity. It may adjust active capacity at eligible plants, so a hand-set level there may change next turn. It also never borrows, picks research, retools, sells or closes plants, or buys rivals; it tells you here when one of those is worth doing. You stay CEO, but a top-10 corporation on autopilot earns the standard CEO influence, not the major tier."}
        </p>
        {!on && confirming && (
          <div className="space-y-2 border-y border-card-border py-2">
            <p className="text-body font-medium">Before you turn autopilot on</p>
            <p className="text-body-sm text-muted">
              Each turn, new plants and expansion share one limit: {CAPEX_PERCENT}% of cash above
              the reserve. Expansion adds at most {STEP_PERCENT}% to any one plant, only where the
              plant is already making money and the new capacity should pay for itself. Replacing
              worn capacity is separate. New plants take many turns to come online, and that cash is
              not available while they build. Autopilot may also reduce active capacity at eligible
              loss-making plants, while keeping the plant and its paid capacity.
            </p>
            <div className="flex gap-2">
              <SmallButton tone="primary" onClick={toggle} disabled={busy}>
                {busy ? "Saving" : "Turn on autopilot"}
              </SmallButton>
              <SmallButton onClick={() => setConfirming(false)} disabled={busy}>
                Cancel
              </SmallButton>
            </div>
          </div>
        )}
        {on && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-card-border py-2">
            <p className="min-w-0 flex-1 text-body-sm text-muted">
              New plants and expansion share one limit each turn: {CAPEX_PERCENT}% of cash above the
              reserve. Expansion adds at most {STEP_PERCENT}% to any one plant at a time and only
              where it should pay off. Replacing worn capacity is separate. Builds take many turns
              to come online.
            </p>
            <SmallButton onClick={toggle} disabled={busy}>
              Turn off autopilot
            </SmallButton>
          </div>
        )}
        {on && autopilot.assistant && (
          <p className="text-body-sm text-muted">
            Assistant: <strong>{autopilot.assistant.name}</strong> ·{" "}
            {Object.values(autopilot.assistant.trackRecord).reduce(
              (total, record) => Math.max(total, record?.turns ?? 0),
              0
            )}{" "}
            turns of operating experience
          </p>
        )}
        {on && proposals.length > 0 && (
          <ul className="divide-y divide-card-border border-y border-card-border">
            {proposals.map((proposal) => (
              <li key={proposal.id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="flex-1 text-body-sm">
                  {proposal.kind === "found"
                    ? `Open ${proposal.sectorType} in ${proposal.stateId}, ${proposal.countryId}.${quote?.id === proposal.id ? ` Current quote: ${formatMoney(quote.totalCostLocal, { symbol: "", cents: true })} in company currency; ${quote.starterUnits} units, ${quote.buildTurns} turns to build.` : " Review a current quote before approving."}`
                    : `Change dividends from ${proposal.fromRate}% to ${proposal.rate}%.`}
                </span>
                <SmallButton
                  onClick={() =>
                    void answerProposal(
                      proposal,
                      true,
                      proposal.kind === "found" && quote?.id !== proposal.id
                    )
                  }
                  disabled={busy}
                >
                  {proposal.kind === "found" && quote?.id !== proposal.id
                    ? "Review quote"
                    : "Approve"}
                </SmallButton>
                <SmallButton onClick={() => void answerProposal(proposal, false)} disabled={busy}>
                  Reject
                </SmallButton>
              </li>
            ))}
          </ul>
        )}
        {on && autopilot.advisories.length === 0 && proposals.length === 0 && (
          <p className="text-body-sm text-muted">Nothing needs you right now.</p>
        )}
        {on && autopilot.advisories.length > 0 && (
          <ul className="divide-y divide-card-border border-y border-card-border">
            {autopilot.advisories.map((advisory) => {
              const copy = AUTOPILOT_ADVISORY_COPY[advisory.kind];
              const turns = Math.max(0, corporation.currentTurn - advisory.sinceTurn);
              return (
                <li key={advisory.kind} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-medium text-warning">{copy.title}</p>
                    <p className="text-body-sm text-muted">{copy.body(advisory.subject)}</p>
                    {turns > 0 && (
                      <p className="text-body-sm text-muted">
                        For {turns} {turns === 1 ? "hour" : "hours"}
                      </p>
                    )}
                  </div>
                  <SmallButton onClick={() => onTabChange(copy.tab)}>{copy.action}</SmallButton>
                </li>
              );
            })}
          </ul>
        )}
        <InlineStatus message={error} tone="error" />
      </div>
      {on && (
        <>
          <OperatorPolicyCard corpId={corpId} />
          <CeoPayCard corpId={corpId} />
        </>
      )}
    </DenseSection>
  );
}
