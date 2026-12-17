"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button, LoadingSpinner } from "@/components/ui";
import { formatPercent, formatScore } from "@/lib/ui/numbers";
import { DenseSection, SmallButton } from "./dense/DenseKit";

interface Offer {
  revision: number;
  proposedBy: "union" | "employer";
  wageLevel: number;
  agreementDurationTurns: number;
  noStrikeTurns: number;
  pensionContributionRate?: number;
  proposedAtTurn: number;
}

interface Campaign {
  campaignId: string;
  unionId: string;
  unionName: string;
  status: "negotiating" | "dispute" | "settled" | "withdrawn" | "lapsed";
  escalationLevel: "none" | "overtime_ban" | "selective_strike" | "industry_strike";
  mediation: {
    wageLevel: number;
    agreementDurationTurns: number;
    noStrikeTurns: number;
    pensionContributionRate?: number;
    unionAccepted: boolean;
    employerAccepted: boolean;
    status: "pending" | "rejected" | "expired";
    expiresAtTurn: number;
  } | null;
  mediationAvailable: boolean;
  mediationUnavailableReason: string | null;
  ratification: {
    status: "open" | "ratified" | "rejected" | "void";
    offerRevision: number;
    openedAtTurn: number;
    closesAtTurn: number;
  } | null;
  currentOffer: Offer;
  offers: Offer[];
  mandate: {
    leverage: number;
    coverage: number;
    grievance: number;
    laborTightness: number;
    lawSupport: number;
  };
  sectorCount: number;
  deadlineTurn: number;
  mediationAvailableTurn: number;
}

interface Agreement {
  agreementId: string;
  unionId: string;
  unionName: string;
  wageLevel: number;
  sectorCount: number;
  expiresAtTurn: number;
  noStrikeUntilTurn: number;
}

interface Draft {
  offerRevision: number;
  wageLevel: string;
  agreementDurationTurns: string;
  noStrikeTurns: string;
  pensionPercent: string;
}

function fmtWage(wage: number): string {
  return `${formatScore(wage, 2)}x`;
}

function fmtPension(rate: number | undefined): string {
  return rate && rate > 0 ? formatPercent(rate * 100, 2) : "None";
}

export default function IndustrialRelationsSection({ corpId }: { corpId: string }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [agreements, setAgreements] = useState<Agreement[]>([]);
  const [currentTurn, setCurrentTurn] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [counterOpenId, setCounterOpenId] = useState<string | null>(null);
  const [leverageOpenId, setLeverageOpenId] = useState<string | null>(null);
  const [historyOpenId, setHistoryOpenId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchCampaigns = useCallback(async () => {
    try {
      const response = await fetch(`/api/corporations/${corpId}/bargaining`);
      if (!response.ok) {
        if (response.status === 403) {
          setEnabled(false);
          return;
        }
        const data = (await response.json().catch(() => null)) as { error?: string } | null;
        setLoadError(apiErrorText(data, "Industrial relations could not be loaded."));
        return;
      }
      const data = (await response.json()) as {
        campaigns: Campaign[];
        agreements: Agreement[];
        currentTurn: number;
      };
      setEnabled(true);
      setCampaigns(data.campaigns);
      setAgreements(data.agreements);
      setCurrentTurn(data.currentTurn);
      setDrafts((current) => {
        const next = { ...current };
        for (const campaign of data.campaigns) {
          const offer = campaign.currentOffer;
          if (current[campaign.campaignId]?.offerRevision === offer.revision) continue;
          next[campaign.campaignId] = {
            offerRevision: offer.revision,
            wageLevel: String(Math.round(offer.wageLevel * 100) / 100),
            agreementDurationTurns: String(offer.agreementDurationTurns),
            noStrikeTurns: String(offer.noStrikeTurns),
            pensionPercent: String(Math.round((offer.pensionContributionRate ?? 0) * 10_000) / 100),
          };
        }
        return next;
      });
    } catch {
      setLoadError("Network error. Industrial relations could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [corpId]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    await fetchCampaigns();
  }, [fetchCampaigns]);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!active) return;
      await fetchCampaigns();
    })();
    return () => {
      active = false;
    };
  }, [fetchCampaigns]);

  async function act(
    campaignId: string,
    action:
      | "accept"
      | "counter"
      | "reject"
      | "request_mediation"
      | "accept_mediation"
      | "reject_mediation"
  ) {
    setPendingId(campaignId);
    setMessage(null);
    const draft = drafts[campaignId];
    const body =
      action === "counter"
        ? {
            action,
            wageLevel: Number(draft?.wageLevel),
            agreementDurationTurns: Number(draft?.agreementDurationTurns),
            noStrikeTurns: Number(draft?.noStrikeTurns),
            pensionContributionRate: Number(draft?.pensionPercent ?? 0) / 100,
          }
        : { action };
    try {
      const response = await fetch(`/api/corporations/${corpId}/bargaining/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      setMessage({
        ok: response.ok,
        text: response.ok ? "Bargaining response recorded." : apiErrorText(data, "Action failed."),
      });
      if (response.ok) {
        if (action === "counter") setCounterOpenId(null);
        await load();
      }
    } catch {
      setMessage({ ok: false, text: "Network error. No bargaining action was recorded." });
    } finally {
      setPendingId(null);
    }
  }

  const openCampaigns = campaigns.filter(
    (campaign) => campaign.status === "negotiating" || campaign.status === "dispute"
  );

  if (enabled === false) return null;

  if (loading) {
    return (
      <section id="ceo-industrial-relations" aria-label="Industrial relations" className="py-2">
        <LoadingSpinner label="Loading industrial relations..." centered />
      </section>
    );
  }

  if (loadError) {
    return (
      <section id="ceo-industrial-relations" className="space-y-2 border-y border-card-border py-2">
        <h3 className="text-body-lg font-semibold text-foreground">Industrial relations</h3>
        <p role="alert" className="text-body-sm text-error">
          {loadError}
        </p>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          Try again
        </Button>
      </section>
    );
  }

  if (enabled !== true) return null;

  const meta = `${openCampaigns.length} open · ${agreements.length} active · Turn ${currentTurn}`;

  return (
    <DenseSection id="ceo-industrial-relations" title="Industrial relations" meta={meta}>
      <div className="space-y-3 pt-1">
        {message && (
          <p
            role={message.ok ? "status" : "alert"}
            className={`text-body-sm font-medium ${message.ok ? "text-success" : "text-error"}`}
          >
            {message.text}
          </p>
        )}

        {openCampaigns.length === 0 ? (
          <p className="py-1 text-body-sm text-muted">No open bargaining campaigns.</p>
        ) : (
          <div className="space-y-2.5">
            {openCampaigns.map((campaign) => {
              const offer = campaign.currentOffer;
              const draft = drafts[campaign.campaignId];
              const canAccept =
                (campaign.status === "negotiating" || campaign.status === "dispute") &&
                offer.proposedBy === "union";
              const canCounter = canAccept;
              const mediation = campaign.mediation;
              const isCounterOpen = counterOpenId === campaign.campaignId;
              const isLeverageOpen = leverageOpenId === campaign.campaignId;
              const isHistoryOpen = historyOpenId === campaign.campaignId;
              const hasEscalation = campaign.escalationLevel !== "none";
              const showDisputeBar =
                campaign.status === "dispute" &&
                (hasEscalation || mediation != null || campaign.mediationAvailable);

              return (
                <article
                  key={campaign.campaignId}
                  className="space-y-2.5 rounded-[var(--corp-rad,6px)] border border-card-border bg-card-elevated/50 p-3 text-body-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <Link
                        href={`/unions/${campaign.unionId}`}
                        className="font-semibold text-primary hover:underline"
                      >
                        {campaign.unionName}
                      </Link>
                      <span className="text-muted">
                        {campaign.sectorCount} {campaign.sectorCount === 1 ? "local" : "locals"} ·
                        Due T{campaign.deadlineTurn}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {hasEscalation && (
                        <span className="rounded-full bg-error/15 px-2 py-0.5 font-semibold capitalize text-error">
                          {campaign.escalationLevel.replaceAll("_", " ")}
                        </span>
                      )}
                      <span
                        className={`rounded-full px-2.5 py-0.5 font-semibold ${
                          campaign.status === "dispute"
                            ? "bg-error/15 text-error"
                            : "bg-warning/15 text-warning"
                        }`}
                      >
                        {campaign.status === "dispute" ? "Dispute" : `Offer ${offer.revision}`}
                      </span>
                    </div>
                  </div>

                  {campaign.ratification?.status === "open" && (
                    <p className="rounded border border-info/30 bg-info/5 px-2.5 py-1.5 text-info">
                      Members voting on offer {campaign.ratification.offerRevision} through T
                      {campaign.ratification.closesAtTurn}.
                    </p>
                  )}
                  {campaign.ratification?.status === "rejected" && (
                    <p className="rounded border border-warning/30 bg-warning/5 px-2.5 py-1.5 text-warning">
                      Members rejected offer {campaign.ratification.offerRevision}.
                    </p>
                  )}

                  {/* Scannable single-line terms strip */}
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                    <Term label="Wage" value={fmtWage(offer.wageLevel)} />
                    <Term label="Term" value={`${offer.agreementDurationTurns}T`} />
                    <Term label="No-strike" value={`${offer.noStrikeTurns}T`} />
                    <Term label="Pension" value={fmtPension(offer.pensionContributionRate)} />
                    <button
                      type="button"
                      aria-expanded={isLeverageOpen}
                      onClick={() =>
                        setLeverageOpenId((id) =>
                          id === campaign.campaignId ? null : campaign.campaignId
                        )
                      }
                      className="inline-flex items-center gap-1 text-muted hover:text-foreground"
                    >
                      <span>Leverage</span>
                      <span className="font-mono font-semibold tabular-nums text-foreground">
                        {formatScore(campaign.mandate.leverage, 0)}
                      </span>
                      <span aria-hidden>{isLeverageOpen ? "▴" : "▾"}</span>
                    </button>
                    {campaign.offers.length > 1 && (
                      <button
                        type="button"
                        aria-expanded={isHistoryOpen}
                        onClick={() =>
                          setHistoryOpenId((id) =>
                            id === campaign.campaignId ? null : campaign.campaignId
                          )
                        }
                        className="text-muted hover:text-foreground hover:underline"
                      >
                        History ({campaign.offers.length})
                      </button>
                    )}
                  </div>

                  {isLeverageOpen && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded border border-card-border bg-card px-2.5 py-1.5 text-muted">
                      <Term label="Coverage" value={formatScore(campaign.mandate.coverage, 0)} />
                      <Term label="Grievance" value={formatScore(campaign.mandate.grievance, 0)} />
                      <Term
                        label="Labour market"
                        value={formatScore(campaign.mandate.laborTightness, 0)}
                      />
                      <Term
                        label="Labour law"
                        value={formatScore(campaign.mandate.lawSupport, 0)}
                      />
                    </div>
                  )}

                  {isHistoryOpen && campaign.offers.length > 1 && (
                    <ol className="space-y-1 rounded border border-card-border bg-card px-2.5 py-1.5 text-muted">
                      {campaign.offers.map((pastOffer) => (
                        <li key={pastOffer.revision}>
                          #{pastOffer.revision} {pastOffer.proposedBy}:{" "}
                          {fmtWage(pastOffer.wageLevel)}, {pastOffer.agreementDurationTurns}T,{" "}
                          {pastOffer.noStrikeTurns}T no-strike · Pension{" "}
                          {fmtPension(pastOffer.pensionContributionRate)}
                        </li>
                      ))}
                    </ol>
                  )}

                  {showDisputeBar && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-warning/30 bg-warning/5 px-2.5 py-2">
                      {mediation ? (
                        <>
                          <div>
                            <span className="font-medium text-foreground">
                              Mediation: {fmtWage(mediation.wageLevel)},{" "}
                              {mediation.agreementDurationTurns}T, {mediation.noStrikeTurns}T
                              no-strike · Pension {fmtPension(mediation.pensionContributionRate)}
                            </span>
                            <span className="ml-2 text-muted">
                              {mediation.status === "pending"
                                ? `Open through T${mediation.expiresAtTurn} (union ${mediation.unionAccepted ? "accepted" : "pending"}, employer ${mediation.employerAccepted ? "accepted" : "pending"})`
                                : `Mediation ${mediation.status}`}
                            </span>
                          </div>
                          {mediation.status === "pending" && !mediation.employerAccepted && (
                            <div className="flex items-center gap-1.5">
                              <SmallButton
                                tone="primary"
                                disabled={pendingId === campaign.campaignId}
                                onClick={() => void act(campaign.campaignId, "accept_mediation")}
                              >
                                Accept mediation
                              </SmallButton>
                              <SmallButton
                                tone="danger"
                                disabled={pendingId === campaign.campaignId}
                                onClick={() => void act(campaign.campaignId, "reject_mediation")}
                              >
                                Reject mediation
                              </SmallButton>
                            </div>
                          )}
                        </>
                      ) : campaign.mediationAvailable ? (
                        <SmallButton
                          disabled={pendingId === campaign.campaignId}
                          onClick={() => void act(campaign.campaignId, "request_mediation")}
                        >
                          Request mediation
                        </SmallButton>
                      ) : null}
                    </div>
                  )}

                  {canAccept ? (
                    <div className="space-y-2.5">
                      {canCounter && isCounterOpen && (
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          <Field
                            label="Counter wage"
                            value={draft?.wageLevel ?? ""}
                            step="0.01"
                            min="0.8"
                            max="1.5"
                            onChange={(value) =>
                              setDrafts((all) => ({
                                ...all,
                                [campaign.campaignId]: { ...draft, wageLevel: value } as Draft,
                              }))
                            }
                          />
                          <Field
                            label="Agreement turns"
                            value={draft?.agreementDurationTurns ?? ""}
                            step="1"
                            min="24"
                            max="192"
                            onChange={(value) =>
                              setDrafts((all) => ({
                                ...all,
                                [campaign.campaignId]: {
                                  ...draft,
                                  agreementDurationTurns: value,
                                } as Draft,
                              }))
                            }
                          />
                          <Field
                            label="No-strike turns"
                            value={draft?.noStrikeTurns ?? ""}
                            step="1"
                            min="0"
                            max={draft?.agreementDurationTurns ?? "192"}
                            onChange={(value) =>
                              setDrafts((all) => ({
                                ...all,
                                [campaign.campaignId]: { ...draft, noStrikeTurns: value } as Draft,
                              }))
                            }
                          />
                          <Field
                            label="Pension %"
                            value={draft?.pensionPercent ?? "0"}
                            step="0.5"
                            min="0"
                            max="15"
                            onChange={(value) =>
                              setDrafts((all) => ({
                                ...all,
                                [campaign.campaignId]: { ...draft, pensionPercent: value } as Draft,
                              }))
                            }
                          />
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          className="bg-success hover:bg-success-muted"
                          disabled={pendingId === campaign.campaignId}
                          onClick={() => void act(campaign.campaignId, "accept")}
                        >
                          Accept offer
                        </Button>
                        {canCounter &&
                          (isCounterOpen ? (
                            <>
                              <Button
                                size="sm"
                                disabled={pendingId === campaign.campaignId}
                                onClick={() => void act(campaign.campaignId, "counter")}
                              >
                                Send counteroffer
                              </Button>
                              <SmallButton onClick={() => setCounterOpenId(null)}>
                                Cancel
                              </SmallButton>
                            </>
                          ) : (
                            <SmallButton
                              disabled={pendingId === campaign.campaignId}
                              onClick={() => setCounterOpenId(campaign.campaignId)}
                            >
                              Counteroffer
                            </SmallButton>
                          ))}
                        {canCounter && (
                          <SmallButton
                            tone="danger"
                            disabled={pendingId === campaign.campaignId}
                            onClick={() => void act(campaign.campaignId, "reject")}
                          >
                            Reject into dispute
                          </SmallButton>
                        )}
                        {campaign.status === "dispute" &&
                          !mediation &&
                          !campaign.mediationAvailable &&
                          campaign.mediationUnavailableReason && (
                            <span
                              className="ml-auto text-muted"
                              title={campaign.mediationUnavailableReason}
                            >
                              Mediation locked
                            </span>
                          )}
                      </div>
                    </div>
                  ) : (
                    <p className="text-muted">
                      {campaign.status === "dispute"
                        ? "In dispute. Waiting on union response."
                        : "Counteroffer sent. Waiting on union response."}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {agreements.length > 0 && (
          <div className="border-t border-card-border pt-3">
            <h4 className="mb-2 text-body font-semibold text-foreground">Active agreements</h4>
            <div className="space-y-1.5">
              {agreements.map((agreement) => (
                <div
                  key={agreement.agreementId}
                  className="flex flex-wrap justify-between gap-2 rounded-[calc(var(--corp-rad,6px)-2px)] bg-card-elevated px-3 py-1.5 text-body-sm"
                >
                  <span>
                    <Link
                      href={`/unions/${agreement.unionId}`}
                      className="text-primary hover:underline"
                    >
                      {agreement.unionName}
                    </Link>
                    : {agreement.sectorCount} {agreement.sectorCount === 1 ? "local" : "locals"} at{" "}
                    {fmtWage(agreement.wageLevel)}
                  </span>
                  <span className="text-muted">
                    Expires T{agreement.expiresAtTurn} · No-strike through T
                    {agreement.noStrikeUntilTurn}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </DenseSection>
  );
}

function Term({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-baseline gap-1">
      <span className="text-muted">{label}</span>
      <span className="font-mono font-semibold tabular-nums text-foreground">{value}</span>
    </span>
  );
}

function Field({
  label,
  value,
  step,
  min,
  max,
  onChange,
}: {
  label: string;
  value: string;
  step: string;
  min: string;
  max: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="text-body-sm text-muted">
      {label}
      <input
        type="number"
        value={value}
        step={step}
        min={min}
        max={max}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 h-7 w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 font-mono text-body-sm text-foreground"
      />
    </label>
  );
}
