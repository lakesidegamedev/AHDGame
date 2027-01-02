"use client";

import { useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { computeQuickFillContributionAmount } from "@/lib/pacs/rules/contributionLaws";
import { formatPacMoney } from "@/lib/pacs/rules/view";
import { formatPercent } from "@/lib/ui/numbers";
import { CorpControls } from "./CorpControls";
import { PacSponsorGift } from "./PacSponsorGift";
import { PAC_BTN_PRIMARY, PAC_INPUT_CLASS, PacSectionHeader, PacSegmentedControl } from "./PacUi";
import type { PacGroupDetail } from "./types";

interface PacContributionSectionProps {
  detail: PacGroupDetail;
  busy: boolean;
  onContribute: (amount: number, fundingSource: "campaign" | "personal") => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function PacContributionSection({
  detail,
  busy,
  onContribute,
  onRefresh,
}: PacContributionSectionProps) {
  const { group, rules, viewer } = detail;
  const countryId = group.countryId;
  const allowCampaign = rules.allowCampaignFundPacContributions ?? true;
  const allowPersonal = rules.allowPersonalPacContributions ?? true;
  const allowCorporate = rules.allowCorporatePacContributions ?? true;

  const defaultSource: "campaign" | "personal" = allowCampaign ? "campaign" : "personal";
  const [fundingSource, setFundingSource] = useState<"campaign" | "personal">(defaultSource);
  const activeSource: "campaign" | "personal" =
    fundingSource === "personal" && !allowPersonal
      ? "campaign"
      : fundingSource === "campaign" && !allowCampaign
        ? "personal"
        : fundingSource;

  const [contributionAmount, setContributionAmount] = useState(() => String(rules.minContribution));
  const myCorps = viewer?.corporations ?? [];

  const availableBalance =
    activeSource === "personal" ? (viewer?.personalBalance ?? 0) : (viewer?.campaignBalance ?? 0);
  const remainingCycleCap = viewer?.remainingCycleCap ?? rules.perCycleContributionCap ?? null;
  const canGiveAsCharacter = allowCampaign || allowPersonal;

  const applyQuickFill = (fraction: number) => {
    const next = computeQuickFillContributionAmount({
      fraction,
      minLegal: rules.minContribution,
      maxLegal: rules.maxContribution,
      availableBalance,
      remainingCycleCap,
    });
    if (next > 0) setContributionAmount(String(next));
  };

  return (
    <Card className="shadow-card" title={viewer ? "Contribute funds" : "Participate"}>
      <div className="mb-4 rounded-lg border border-card-border bg-background/60 px-3 py-2.5 text-body-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-foreground">National PAC contribution law</span>
          <span className="font-mono tabular-nums text-muted">
            {formatPacMoney(rules.minContribution, countryId)} –{" "}
            {formatPacMoney(rules.maxContribution, countryId)} per gift
            {rules.perCycleContributionCap != null
              ? ` · ${formatPacMoney(rules.perCycleContributionCap, countryId)}/cycle cap`
              : " · No cycle cap"}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Badge color={allowCampaign ? "success" : "error"}>
            Campaign funds: {allowCampaign ? "Allowed" : "Banned"}
          </Badge>
          <Badge color={allowPersonal ? "success" : "error"}>
            Personal wealth: {allowPersonal ? "Allowed" : "Banned"}
          </Badge>
          <Badge color={allowCorporate ? "success" : "error"}>
            Corporations: {allowCorporate ? "Allowed" : "Banned"}
          </Badge>
          {rules.coolingOffTurns != null && rules.coolingOffTurns > 0 && (
            <Badge color="warning">
              Cooling-off: {rules.coolingOffTurns} turn{rules.coolingOffTurns === 1 ? "" : "s"}{" "}
              after office
            </Badge>
          )}
        </div>
      </div>

      {!viewer ? (
        <div className="space-y-3 text-body-sm text-muted">
          <p>
            Sign in with a character to join this group, contribute funds, configure corporate
            giving, or vote for leadership.
          </p>
          <Link href="/login" className={PAC_BTN_PRIMARY}>
            Sign in
          </Link>
        </div>
      ) : !rules.enabled ? (
        <p className="text-body-sm text-muted">
          Political groups are currently disabled in this country.
        </p>
      ) : (
        <div className="space-y-4">
          {viewer.isMember ? (
            viewer.coolingOffEndsTurn != null ? (
              <p className="text-body-sm text-warning">
                You left office recently. National law lets you give to political groups again from
                turn {viewer.coolingOffEndsTurn}.
              </p>
            ) : canGiveAsCharacter ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-body-sm">
                  <span className="text-muted">Your cumulative gifts</span>
                  <span className="font-mono font-semibold tabular-nums text-foreground">
                    {formatPacMoney(viewer.contribution.amount, countryId)} (
                    {formatPercent(viewer.contribution.share * 100, 1)} control share)
                  </span>
                </div>

                {allowCampaign && allowPersonal && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm">
                    <span className="text-muted">Funding source</span>
                    <PacSegmentedControl
                      ariaLabel="Contribution funding source"
                      value={activeSource}
                      onChange={setFundingSource}
                      options={[
                        {
                          value: "campaign",
                          label: `Campaign (${formatPacMoney(viewer.campaignBalance ?? 0, countryId, { compact: true })})`,
                        },
                        {
                          value: "personal",
                          label: `Personal (${formatPacMoney(viewer.personalBalance ?? 0, countryId, { compact: true })})`,
                        },
                      ]}
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-end gap-2">
                  <label
                    htmlFor="pac-contribution-amount"
                    className="min-w-[11rem] flex-1 text-body-sm text-muted"
                  >
                    Give {activeSource === "personal" ? "personal funds" : "campaign funds"} (
                    {formatPacMoney(rules.minContribution, countryId)} to{" "}
                    {formatPacMoney(rules.maxContribution, countryId)}
                    {remainingCycleCap != null
                      ? ` · ${formatPacMoney(remainingCycleCap, countryId)} cycle cap left`
                      : ""}
                    )
                    <input
                      id="pac-contribution-amount"
                      type="number"
                      inputMode="numeric"
                      min={rules.minContribution}
                      max={rules.maxContribution}
                      value={contributionAmount}
                      disabled={busy}
                      onChange={(event) => setContributionAmount(event.target.value)}
                      className={`${PAC_INPUT_CLASS} mt-1 font-mono tabular-nums`}
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { label: "25%", fraction: 0.25 },
                      { label: "50%", fraction: 0.5 },
                      { label: "Max Legal", fraction: 1 },
                    ].map((quick) => (
                      <button
                        key={quick.label}
                        type="button"
                        disabled={busy || availableBalance <= 0}
                        onClick={() => applyQuickFill(quick.fraction)}
                        className="h-8 rounded-md border border-card-border bg-background px-2 font-mono text-body-sm tabular-nums text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-45"
                      >
                        {quick.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={busy || !contributionAmount}
                      onClick={() => {
                        const parsed = Math.round(Number(contributionAmount));
                        if (Number.isFinite(parsed) && parsed > 0) {
                          void onContribute(parsed, activeSource);
                        }
                      }}
                      className={PAC_BTN_PRIMARY}
                    >
                      Contribute
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-body-sm text-warning">
                Both campaign-fund and personal-wealth PAC contributions are currently prohibited by
                national law.
              </p>
            )
          ) : viewer.memberOfOtherGroup ? (
            <p className="text-body-sm text-muted">
              You currently belong to{" "}
              <Link
                href={`/pacs/${viewer.memberOfOtherGroup.id}`}
                className="font-medium text-primary hover:underline"
              >
                {viewer.memberOfOtherGroup.name}
              </Link>
              . You can belong to one group at a time. Domestic companies you run can still
              contribute below when permitted by law.
            </p>
          ) : (
            <p className="text-body-sm text-muted">
              Join this group in the header to contribute funds, vote for the leader, and receive
              member payouts. Domestic companies you run can still contribute below when permitted
              by law.
            </p>
          )}

          <PacSponsorGift detail={detail} onDone={onRefresh} />

          {myCorps.length > 0 && (
            <div className="space-y-1 border-t border-card-border pt-4">
              <PacSectionHeader
                title="Companies you run"
                meta={String(myCorps.length)}
                help={`Domestic companies can make a one-time gift or set a recurring target up to ${Math.round(rules.corpTargetPercentCap * 10000) / 100}% of cash or ${formatPacMoney(rules.corpTargetMax, countryId)}/turn. Companies do not receive member payouts.`}
              />
              {!allowCorporate ? (
                <p className="text-body-sm text-warning">
                  Corporate PAC contributions are currently banned under national law.
                </p>
              ) : (
                <div className="divide-y divide-card-border/60">
                  {myCorps.map((corp) => (
                    <CorpControls
                      key={`${corp.corporationId}:${corp.targetForGroup?.mode ?? "none"}:${corp.targetForGroup?.amount ?? 0}:${corp.targetForGroup?.percent ?? 0}`}
                      groupId={group.id}
                      countryId={countryId}
                      corp={corp}
                      rules={rules}
                      onDone={onRefresh}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
