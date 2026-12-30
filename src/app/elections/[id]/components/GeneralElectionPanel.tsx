"use client";

import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { PresidentialRunoffPanel } from "./PresidentialRunoffPanel";
import { RussianPresidentialResultPanel } from "./RussianPresidentialResultPanel";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import { useCurrency } from "@/contexts/CurrencyContext";

import React, { useState, useCallback, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/contexts/ToastContext";
import { GeneralVoteCharts, type LineSeries } from "./ElectionDetailCharts";
import { buildGeneralColors } from "@/lib/utils/politics";
import type { CandidateDetail, GeneralVotes } from "./ElectionDetailTypes";
import { KeyInsightsPanel } from "./KeyInsightsPanel";
import { StateByStateResultsTable } from "./StateByStateResultsTable";
import { PresidentialWinnerBanner } from "./PresidentialWinnerBanner";
import { ElectoralCollegeBar } from "./ElectoralCollegeBar";
import { PresidentialCandidateTable } from "./PresidentialCandidateTable";
import { CandidateComparisonCards } from "./CandidateComparisonCards";
import { ContingentElectionPanel } from "./ContingentElectionPanel";
import { ContingentHouseVotePanel } from "./ContingentHouseVotePanel";
import {
  assessContingentEvRisk,
  isContingentResolutionMode,
  PRESIDENTIAL_EV_NEEDED,
  electoralMajorityFor,
  collegeSizeFromEvByState,
  resolvePresidentialWinnerCandidateId,
} from "@/lib/elections/presidentialResolutionDisplay";
import { ContingentRiskBanner } from "./ContingentRiskBanner";
import { ContingentResolutionPendingBanner } from "./ContingentResolutionPendingBanner";
import {
  CAMPAIGN_STRENGTH_BATCH_STEPS,
  CAMPAIGN_STRENGTH_CONTRIBUTION_NPI_MULTIPLIER,
  campaignStrengthBatchQuote,
  maxAffordableCampaignStrengthClicks,
} from "@/lib/campaigns/campaignStrength";
import { campaignLocalRate, getCampaignCurrency } from "@/lib/campaigns/rules/currency";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

/** ×1, one of the batch steps, or "as many as I can pay for right now". */
type SupportClicks = number | "max";

export function GeneralElectionPanel({
  tally,
  candidates,
  isEnded,
  electionType = "governor",
  electionId,
  myCharId,
  myEndorsedCandidateId: initialEndorsedId,
  countryId = "US",
  showCollegeSummary = true,
  showTrends = true,
  isRunoff = false,
  russianPresidentialBallot = false,
  presidentialRunoffElectionId,
  presidentialRunoffDecided = false,
}: {
  tally: GeneralVotes;
  candidates: CandidateDetail[];
  isEnded: boolean;
  electionType?:
    "senate" | "house" | "stateSenate" | "governor" | "president" | "commons" | (string & {});
  electionId?: string;
  myCharId?: string | null;
  myEndorsedCandidateId?: string | null;
  countryId?: CountryId;
  /**
   * Whether to draw the electoral-college bar and the per-ticket table.
   *
   * False where a caller has already stated both above this panel, so the
   * standing is not repeated on the same page. The map and other displays
   * still render.
   */
  showCollegeSummary?: boolean;
  /**
   * Whether to draw the trend charts. False where a caller has given them a
   * pane of their own, so the page does not plot the same race twice.
   */
  showTrends?: boolean;
  /** Second round of a two-round presidential election. */
  isRunoff?: boolean;
  /** Russia's native single-ballot presidential race (not the general two-round one). */
  russianPresidentialBallot?: boolean;
  /** The runoff opened from this first round, when the race went to two rounds. */
  presidentialRunoffElectionId?: string;
  /** True when this first round sent the top two to a runoff, so it named no winner. */
  presidentialRunoffDecided?: boolean;
}) {
  const router = useRouter();
  const { baseRates: campaignRates } = useCurrency();
  const { campaignPriceLevel, preset: worldPreset } = useWorldFlags();
  const { showToast } = useToast();
  const [endorsedCandidateId, setEndorsedCandidateId] = useState<string | null>(
    initialEndorsedId ?? null
  );
  const [endorsing, setEndorsing] = useState(false);
  const [supportingCampaignId, setSupportingCampaignId] = useState<string | null>(null);
  const [supporting, setSupporting] = useState(false);
  const [supportError, setSupportError] = useState("");
  const [supportResult, setSupportResult] = useState<{
    clicks: number;
    strengthAdded: number;
    costFunds: number;
    costActions: number;
    currencyCode: CurrencyCode;
  } | null>(null);
  const [campaignStrengthOverrides, setCampaignStrengthOverrides] = useState<
    Record<string, number>
  >({});
  /** Contributor stats behind the cost preview and the Max click count. */
  const [contributor, setContributor] = useState<{
    nationalInfluence: number;
    actions: number;
    campaignFunds: number;
  } | null>(null);
  /** Batch size for the next contribution. "max" resolves against live stats. */
  const [supportClicks, setSupportClicks] = useState<SupportClicks>(1);

  const isPresident = electionType === "president";
  const isUsPresident = isPresident && countryHasFeature("usUi", countryId);
  const canEndorse = !!myCharId && !isEnded && !!electionId;
  const canSupport = isPresident && !!myCharId && !isEnded;

  // Contributor stats for the Support Campaign cost preview (same source as the
  // campaign-page CampaignStrengthPanel). Actions and the campaign-fund balance
  // come along for the ride because "Max" has to be previewed against them.
  // `campaignFundsStored` is the canonical LOCAL balance, which is the same unit
  // the quote is compared in.
  const loadContributor = useCallback(async () => {
    if (!myCharId) {
      setContributor(null);
      return;
    }
    try {
      const res = await fetch("/api/auth/me");
      const data = res.ok ? await res.json() : null;
      const c = data?.user?.character;
      setContributor(
        c
          ? {
              nationalInfluence: c.nationalInfluence ?? 0,
              actions: c.actions ?? 0,
              campaignFunds: c.campaignFundsStored ?? c.funds ?? 0,
            }
          : null
      );
    } catch {
      setContributor(null);
    }
  }, [myCharId]);

  useEffect(() => {
    void loadContributor();
  }, [loadContributor]);

  /**
   * Everything the Support modal needs to price a batch: the campaign's current
   * strength (the quote is a function of it), the per-click yield, and the
   * largest count the player can pay for.
   *
   * `maxAffordableCampaignStrengthClicks` is the same function the server runs,
   * against the same inputs, so the Max chip's count is the batch the server
   * executes: but the server re-resolves it rather than trusting this number,
   * because a rival contribution lands on `currentCS` and moves the price.
   */
  const supportContext = useMemo(() => {
    if (!supportingCampaignId || !contributor || contributor.nationalInfluence <= 0) return null;
    const target = candidates.find((c) => c.campaignId === supportingCampaignId);
    const currentCS =
      campaignStrengthOverrides[supportingCampaignId] ?? target?.campaignStrength ?? 0;
    const strengthPerClick =
      contributor.nationalInfluence * CAMPAIGN_STRENGTH_CONTRIBUTION_NPI_MULTIPLIER;
    const fundsRate = campaignLocalRate(countryId, campaignRates, worldPreset) * campaignPriceLevel;
    return {
      currentCS,
      strengthPerClick,
      fundsRate,
      currencyCode: getCampaignCurrency(countryId, worldPreset),
      maxClicks: maxAffordableCampaignStrengthClicks({
        currentStrength: currentCS,
        strengthPerClick,
        availableFunds: contributor.campaignFunds,
        availableActions: contributor.actions,
        fundsRate,
      }),
    };
  }, [
    supportingCampaignId,
    contributor,
    candidates,
    campaignStrengthOverrides,
    countryId,
    campaignRates,
    campaignPriceLevel,
    worldPreset,
  ]);

  /** Cost of `clicks` contributions, or null when the player can't afford them. */
  const quoteSupport = useCallback(
    (clicks: SupportClicks) => {
      if (!supportContext) return null;
      const resolved = clicks === "max" ? supportContext.maxClicks : clicks;
      if (resolved < 1) return null;
      const quote = campaignStrengthBatchQuote(
        supportContext.currentCS,
        supportContext.strengthPerClick,
        resolved
      );
      const costFunds = Math.round(quote.costFunds * supportContext.fundsRate);
      return {
        clicks: resolved,
        strengthAdded: quote.strengthAdded,
        costFunds,
        costActions: quote.costActions,
        currencyCode: supportContext.currencyCode,
        affordable: resolved <= supportContext.maxClicks,
      };
    },
    [supportContext]
  );

  const supportPreview = useMemo(() => quoteSupport(supportClicks), [quoteSupport, supportClicks]);

  /**
   * ×1, the fixed batch steps, then Max. Steps the player cannot pay for are
   * disabled rather than hidden, so the row does not reshuffle as a rival's
   * contributions push the price up mid-race.
   */
  const supportClickOptions = useMemo(() => {
    const maxClicks = supportContext?.maxClicks ?? 0;
    return [
      { value: 1 as SupportClicks, label: "×1", enabled: maxClicks >= 1 },
      ...CAMPAIGN_STRENGTH_BATCH_STEPS.map((step) => ({
        value: step as SupportClicks,
        label: `×${step}`,
        enabled: maxClicks >= step,
      })),
      {
        value: "max" as SupportClicks,
        label: maxClicks > 0 ? `Max (×${maxClicks})` : "Max",
        enabled: maxClicks >= 1,
      },
    ];
  }, [supportContext]);

  const handleEndorse = useCallback(
    async (electionCandidateId: string) => {
      if (!electionId || endorsing) return;

      // If already endorsed this candidate, withdraw. endorsedCandidateId
      // and electionCandidateId are both electionCandidates row ids.
      const isWithdraw = endorsedCandidateId === electionCandidateId;

      setEndorsing(true);
      try {
        if (isWithdraw) {
          const res = await fetch(`/api/elections/${electionId}/endorse`, { method: "DELETE" });
          if (res.ok) {
            setEndorsedCandidateId(null);
            showToast("Endorsement withdrawn", "info");
          } else {
            const data = await res.json();
            showToast(apiErrorText(data, "Failed to withdraw endorsement"), "error");
          }
        } else {
          const res = await fetch(`/api/elections/${electionId}/endorse`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ candidateId: electionCandidateId }),
          });
          const data = await res.json();
          if (res.ok) {
            setEndorsedCandidateId(data.endorsement.candidateId);
            showToast("Endorsement recorded", "success");
          } else {
            showToast(apiErrorText(data, "Failed to endorse candidate"), "error");
          }
        }
      } catch {
        showToast("Network error — please try again", "error");
      } finally {
        setEndorsing(false);
      }
    },
    [electionId, endorsedCandidateId, endorsing, showToast]
  );

  const handleSupportOpen = useCallback((campaignId: string) => {
    setSupportingCampaignId(campaignId);
    setSupportError("");
    setSupportResult(null);
    setSupportClicks(1);
  }, []);

  const handleSupportConfirm = useCallback(async () => {
    if (!supportingCampaignId || supporting) return;
    setSupporting(true);
    setSupportError("");
    try {
      const res = await fetch(`/api/campaigns/${supportingCampaignId}/campaign-strength`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // "max" goes over the wire as-is so the server sizes the batch against
        // the campaign strength it actually holds, not the one this page rendered.
        body: JSON.stringify({ clicks: supportClicks }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSupportError(apiErrorText(data, "Failed to contribute"));
        return;
      }
      if (supportingCampaignId != null && data.campaignStrength != null) {
        setCampaignStrengthOverrides((prev: Record<string, number>) => ({
          ...prev,
          [supportingCampaignId]: data.campaignStrength,
        }));
      }
      setSupportResult({
        clicks: data.clicks ?? 1,
        strengthAdded: data.strengthAdded,
        costFunds: data.costFunds,
        costActions: data.costActions,
        currencyCode:
          (data.currencyCode as CurrencyCode | undefined) ??
          getCampaignCurrency(countryId, worldPreset),
      });
      // Actions and campaign funds just moved. Without this the next Max in the
      // same session would be sized against the pre-spend balance and get
      // rejected by the server's own affordability gate.
      void loadContributor();
      router.refresh();
    } catch {
      setSupportError("Network error");
    } finally {
      setSupporting(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supportingCampaignId, supportClicks, loadContributor, router, countryId]);

  const totalVotesCast = Object.values(tally.totalVotes).reduce((s, v) => s + v, 0);
  const grandTotal = Math.max(1, totalVotesCast);

  const electoralVotes = isUsPresident ? tally.electoralVotesByCandidate : undefined;

  const sorted = [...candidates].sort((a, b) => {
    if (isUsPresident && electoralVotes) {
      return (electoralVotes[b.id] ?? 0) - (electoralVotes[a.id] ?? 0);
    }
    return (tally.totalVotes[b.id] ?? 0) - (tally.totalVotes[a.id] ?? 0);
  });
  const colorMap = buildGeneralColors(sorted);

  // The vote-share donut went with the Blend layout: the count now leads with
  // the share as a large serif figure per candidate, and a second reading of
  // the same split earned no room.
  const lineSeries: LineSeries[] = sorted.map((c) => ({
    id: c.id,
    name: c.characterName,
    color: colorMap.get(c.id)!,
  }));

  const supportModal = (
    <Modal
      open={!!supportingCampaignId}
      title="Support campaign"
      onClose={() => {
        if (!supporting) {
          setSupportingCampaignId(null);
          setSupportResult(null);
          setSupportError("");
        }
      }}
    >
      <div className="space-y-4 text-body">
        {supportResult ? (
          <div className="space-y-2">
            <p className="text-success text-body font-medium">Contribution successful!</p>
            <p className="text-muted text-body-sm">
              Added{" "}
              <span className="text-foreground font-medium">
                {supportResult.strengthAdded.toFixed(1)}
              </span>{" "}
              campaign strength
              {supportResult.clicks > 1 ? ` across ×${supportResult.clicks}` : ""} for{" "}
              <span className="text-warning font-medium">
                {formatCurrencyFaceAmount(supportResult.costFunds, supportResult.currencyCode)}
              </span>{" "}
              and <span className="text-info font-medium">{supportResult.costActions} actions</span>
              .
            </p>
            <button
              onClick={() => {
                setSupportingCampaignId(null);
                setSupportResult(null);
              }}
              className="w-full rounded-lg bg-primary/10 border border-primary/30 px-4 py-2 text-body-sm font-medium text-primary hover:bg-primary/20 transition-colors"
            >
              Done
            </button>
          </div>
        ) : (
          <>
            <div>
              <div className="text-body-sm font-medium text-muted">Amount</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {supportClickOptions.map((opt) => {
                  const isActive =
                    opt.value === "max" ? supportClicks === "max" : supportClicks === opt.value;
                  return (
                    <button
                      key={String(opt.value)}
                      type="button"
                      onClick={() => setSupportClicks(opt.value)}
                      disabled={supporting || !opt.enabled}
                      title={opt.enabled ? undefined : "You cannot afford this many"}
                      className={`rounded-lg border px-3 py-1.5 text-body-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        isActive
                          ? "bg-primary text-primary-foreground border-transparent"
                          : "border-card-border text-muted hover:text-foreground"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-body-sm text-muted">
                A batch costs exactly what the same number of single contributions would: it just
                spends them in one go.
              </p>
            </div>
            <p className="text-muted text-body-sm">
              {supportPreview ? (
                <>
                  Spend{" "}
                  <span className="font-medium text-warning">
                    {formatCurrencyFaceAmount(
                      supportPreview.costFunds,
                      supportPreview.currencyCode
                    )}
                  </span>{" "}
                  and{" "}
                  <span className="font-medium text-info">
                    {supportPreview.costActions} actions
                  </span>{" "}
                  to add{" "}
                  <span className="font-medium text-primary">
                    {supportPreview.strengthAdded.toFixed(1)} strength
                  </span>
                  ?
                </>
              ) : supportContext ? (
                <>You cannot afford a contribution to this campaign right now.</>
              ) : (
                <>Loading contribution cost…</>
              )}
            </p>
            {/* A selected step can fall out of reach without the player
                    touching anything: contributing raises the campaign's
                    strength, which raises the price of the next batch. Say so
                    rather than leaving Confirm mysteriously dead. */}
            {supportPreview && !supportPreview.affordable && (
              <p className="text-error text-body-sm">
                You can afford {supportContext?.maxClicks ?? 0} of these right now.
              </p>
            )}
            <InlineError error={supportError} className="text-error text-body-sm" />
            <div className="flex gap-2">
              <button
                onClick={handleSupportConfirm}
                disabled={supporting || !supportPreview?.affordable}
                className="flex-1 rounded-lg bg-primary px-3 py-2 text-body-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border transition-colors"
              >
                {supporting
                  ? "Contributing..."
                  : supportPreview && supportPreview.clicks > 1
                    ? `Confirm ×${supportPreview.clicks}`
                    : "Confirm"}
              </button>
              <button
                onClick={() => {
                  setSupportingCampaignId(null);
                  setSupportError("");
                }}
                disabled={supporting}
                className="flex-1 rounded-lg border border-card-border px-3 py-2 text-body-sm font-medium text-muted hover:text-foreground transition-colors"
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
  if (isRunoff && isPresident && !isUsPresident && !tally.russianPresidentialResult)
    return (
      <>
        <PresidentialRunoffPanel
          candidates={sorted}
          tally={tally}
          countryId={countryId}
          isEnded={isEnded}
          canEndorse={canEndorse}
          endorsedCandidateId={endorsedCandidateId}
          endorsing={endorsing}
          onEndorse={handleEndorse}
          canSupport={canSupport}
          supporting={supporting}
          onSupport={handleSupportOpen}
        />
        {supportModal}
      </>
    );
  if (
    countryHasFeature("ruUi", countryId) &&
    electionType === "president" &&
    russianPresidentialBallot
  )
    return (
      <>
        <RussianPresidentialResultPanel
          countryId={countryId}
          candidates={sorted}
          tally={tally}
          canEndorse={canEndorse}
          endorsedCandidateId={endorsedCandidateId}
          endorsing={endorsing}
          onEndorse={handleEndorse}
          canSupport={canSupport}
          supporting={supporting}
          onSupport={handleSupportOpen}
        />
        {supportModal}
      </>
    );

  // Presidential election - enhanced table view
  if (isPresident) {
    // Era-aware college: sum the active apportionment's per-state EVs (531 on
    // 1950s worlds, 538 modern) and take its majority; fall back to the modern
    // constants when the payload predates evByState.
    const liveCollege = collegeSizeFromEvByState(tally.evByState);
    const totalEV = liveCollege > 0 ? liveCollege : 538;
    const evNeeded = liveCollege > 0 ? electoralMajorityFor(liveCollege) : PRESIDENTIAL_EV_NEEDED;
    const contingentRisk =
      isUsPresident && !isEnded && electoralVotes
        ? assessContingentEvRisk(electoralVotes, evNeeded)
        : null;

    const firstRoundWentToRunoff =
      isEnded && !isRunoff && (presidentialRunoffDecided || !!presidentialRunoffElectionId);
    const winnerCandidateId = firstRoundWentToRunoff
      ? null
      : isUsPresident
        ? resolvePresidentialWinnerCandidateId(
            electoralVotes,
            tally.resolutionMode,
            tally.contingentResult,
            evNeeded
          )
        : isEnded
          ? (sorted[0]?.id ?? null)
          : null;
    const winner =
      isEnded && winnerCandidateId
        ? (sorted.find((c) => c.id === winnerCandidateId) ?? null)
        : null;
    const runoffFinalists = firstRoundWentToRunoff
      ? sorted
          .slice(0, 2)
          .map((c) => tally.candidateNames[c.id] ?? c.characterName)
          .filter(Boolean)
      : [];

    return (
      <div className="space-y-4">
        {isUsPresident &&
          isEnded &&
          (tally.contingentResolutionPending || tally.executiveSeatingPending) &&
          !winner && (
            <ContingentResolutionPendingBanner
              phase={
                tally.executiveSeatingPending && !tally.contingentResolutionPending
                  ? "seating"
                  : "ballot"
              }
            />
          )}

        {/* The Blend hero carries this banner beside its college bar, and that
            screen mounts this panel with the college summary turned off. */}
        {showCollegeSummary && contingentRisk?.atRisk && (
          <ContingentRiskBanner
            risk={contingentRisk}
            candidateNames={tally.candidateNames}
            projection={tally.contingentProjection}
          />
        )}

        {/* A first round that sent the top two to a runoff names no winner. */}
        {firstRoundWentToRunoff && (
          <div className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
            <p className="font-semibold">No candidate won a majority</p>
            <p className="text-body-sm text-muted">
              {runoffFinalists.length === 2
                ? `${runoffFinalists[0]} and ${runoffFinalists[1]} advance to a runoff that decides the presidency.`
                : "The top two advance to a runoff that decides the presidency."}
            </p>
            {presidentialRunoffElectionId && !isUsPresident && (
              <Link
                className="text-primary underline text-body-sm"
                href={`/elections/${presidentialRunoffElectionId}`}
              >
                View the runoff
              </Link>
            )}
          </div>
        )}

        {/* Winner Announcement Banner (only when resolved) */}
        {isEnded && winner && (
          <PresidentialWinnerBanner
            winner={winner}
            winnerColor={colorMap.get(winner.id)!}
            electoralVotes={electoralVotes}
            popularVotePct={((tally.totalVotes[winner.id] ?? 0) / grandTotal) * 100}
            resolutionMode={isUsPresident ? tally.resolutionMode : undefined}
            contingentResult={isUsPresident ? tally.contingentResult : undefined}
          />
        )}

        {/* Unified Electoral Vote Distribution Bar */}
        {showCollegeSummary && electoralVotes && (
          <ElectoralCollegeBar
            sorted={sorted}
            colorMap={colorMap}
            electoralVotes={electoralVotes}
            isEnded={isEnded}
            evNeeded={evNeeded}
            totalEV={totalEV}
            winnerCandidateId={winnerCandidateId}
          />
        )}

        {isEnded &&
          tally.contingentResult &&
          electoralVotes &&
          isContingentResolutionMode(tally.resolutionMode) && (
            <ContingentElectionPanel
              contingentResult={tally.contingentResult}
              resolutionMode={tally.resolutionMode}
              candidates={sorted}
              candidateNames={tally.candidateNames}
              colorMap={colorMap}
              electoralVotes={electoralVotes}
            />
          )}

        {isEnded && electionId && electoralVotes && tally.contingentResult && (
          <ContingentHouseVotePanel electionId={electionId} colorMap={colorMap} />
        )}

        {/* Detailed stats table */}
        {showCollegeSummary && (
          <PresidentialCandidateTable
            sorted={sorted}
            colorMap={colorMap}
            tally={tally}
            grandTotal={grandTotal}
            totalVotesCast={totalVotesCast}
            isEnded={isEnded}
            electoralVotes={electoralVotes}
            winnerCandidateId={winnerCandidateId}
            canEndorse={canEndorse}
            endorsedCandidateId={endorsedCandidateId}
            endorsing={endorsing}
            onEndorse={handleEndorse}
            canSupport={canSupport}
            supporting={supporting}
            onSupport={handleSupportOpen}
            campaignStrengthOverrides={campaignStrengthOverrides}
            showCampaignStrength={isPresident}
            race={electionId ? { id: electionId, countryId } : undefined}
          />
        )}

        {/* Charts */}
        {showTrends && (
          <div className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
            <div className="text-body font-semibold mb-3">Election trends</div>
            <GeneralVoteCharts
              snapshots={tally.turnSnapshots}
              series={lineSeries}
              evByTurn={isUsPresident ? tally.evByTurn : undefined}
            />
          </div>
        )}

        {/* Enhanced Resolved Election Display */}
        {isEnded && tally.stateVoteData && (
          <>
            {/* Candidate Comparison Cards */}
            <CandidateComparisonCards
              sorted={sorted}
              colorMap={colorMap}
              tally={tally}
              grandTotal={grandTotal}
              electoralVotes={electoralVotes}
              winner={winner}
            />

            {/* Key Insights Panel */}
            <KeyInsightsPanel
              tally={tally}
              candidates={sorted}
              colorMap={colorMap}
              electoralVotes={electoralVotes}
            />

            {/* State-by-State Results Table */}
            <StateByStateResultsTable tally={tally} candidates={sorted} colorMap={colorMap} />
          </>
        )}

        {/* Support Campaign Modal */}
        {supportModal}
      </div>
    );
  }

  // Only the presidency renders on the election page; every other race's
  // results live in Campaign Manager.
  return null;
}
