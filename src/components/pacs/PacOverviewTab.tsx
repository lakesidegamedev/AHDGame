"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { contributionKindLabel, ledgerTypeLabel, policyAreaLabel } from "@/lib/pacs/labels";
import { formatPacMoney } from "@/lib/pacs/rules/view";
import { formatPercent } from "@/lib/ui/numbers";
import { CorpControls } from "./CorpControls";
import {
  PAC_BTN_PRIMARY,
  PAC_INPUT_CLASS,
  PacEntityLink,
  PacKVRow,
  PacSectionHeader,
} from "./PacUi";
import type { PacGroupDetail } from "./types";

interface PacOverviewTabProps {
  detail: PacGroupDetail;
  busy: boolean;
  onContribute: (amount: number) => Promise<void>;
  onRefresh: () => Promise<void>;
  onOpenLedger: () => void;
}

function buildContributionPresets(min: number, max: number): number[] {
  const candidates = [
    Math.min(max, Math.max(min, min * 5)),
    Math.min(max, Math.max(min, min * 10)),
    Math.min(max, Math.max(min, Math.round(max / 2))),
  ];
  const unique: number[] = [];
  for (const value of candidates) {
    if (value >= min && value <= max && !unique.includes(value)) {
      unique.push(value);
    }
  }
  return unique;
}

export function PacOverviewTab({
  detail,
  busy,
  onContribute,
  onRefresh,
  onOpenLedger,
}: PacOverviewTabProps) {
  const { group, rules, viewer } = detail;
  const countryId = group.countryId;
  const presets = useMemo(
    () => buildContributionPresets(rules.minContribution, rules.maxContribution),
    [rules.minContribution, rules.maxContribution]
  );
  const [contributionAmount, setContributionAmount] = useState(() =>
    String(presets[1] ?? rules.minContribution)
  );
  const myCorps = viewer?.corporations ?? [];
  const totalDonated = detail.contributions.reduce((sum, entry) => sum + entry.amount, 0);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_310px]">
      <div className="space-y-6 rounded-xl border border-card-border bg-card p-5">
        <div>
          <PacSectionHeader
            title={viewer ? "Funding & contributions" : "Participate"}
            meta={
              viewer
                ? viewer.isMember
                  ? `Your share: ${formatPercent(viewer.contribution.share * 100, 1)}`
                  : "Not a member"
                : undefined
            }
            help="Gifts come from personal campaign funds and set your dollar-weighted voting power and share of future member payouts."
          />

          {!viewer ? (
            <div className="space-y-3 pt-2.5 text-body-sm text-muted">
              <p>
                Sign in with a character to join this group, contribute campaign funds, configure
                corporate giving, or vote for leadership.
              </p>
              <Link href="/login" className={PAC_BTN_PRIMARY}>
                Sign in
              </Link>
            </div>
          ) : !rules.enabled ? (
            <p className="pt-2.5 text-body-sm text-muted">
              Political groups are currently disabled in this country.
            </p>
          ) : (
            <div className="space-y-4 pt-2.5">
              {viewer.isMember ? (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-body-sm">
                    <span className="text-muted">Your cumulative gifts</span>
                    <span className="font-mono font-semibold tabular-nums text-foreground">
                      {formatPacMoney(viewer.contribution.amount, countryId)} ·{" "}
                      {formatPercent(viewer.contribution.share * 100, 1)} voting power
                    </span>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <label
                      htmlFor="pac-contribution-amount"
                      className="min-w-[11rem] flex-1 text-body-sm text-muted"
                    >
                      Give campaign funds ({formatPacMoney(rules.minContribution, countryId)} to{" "}
                      {formatPacMoney(rules.maxContribution, countryId)})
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
                      {presets.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          disabled={busy}
                          onClick={() => setContributionAmount(String(preset))}
                          className="h-8 rounded-md border border-card-border bg-background px-2 font-mono text-body-sm tabular-nums text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-45"
                        >
                          {formatPacMoney(preset, countryId, { compact: true })}
                        </button>
                      ))}
                      <button
                        type="button"
                        disabled={busy || !contributionAmount}
                        onClick={() => {
                          const parsed = Math.round(Number(contributionAmount));
                          if (Number.isFinite(parsed) && parsed > 0) {
                            void onContribute(parsed);
                          }
                        }}
                        className={PAC_BTN_PRIMARY}
                      >
                        Contribute
                      </button>
                    </div>
                  </div>
                </div>
              ) : viewer.memberOfOtherGroup ? (
                <p className="text-body-sm text-muted">
                  You currently belong to{" "}
                  <Link
                    href={`/pacs/${viewer.memberOfOtherGroup.id}`}
                    className="font-medium text-primary-ink hover:underline"
                  >
                    {viewer.memberOfOtherGroup.name}
                  </Link>
                  . A player can belong to one political group at a time; leave that group first to
                  join here. Domestic companies you run can still contribute below without joining.
                </p>
              ) : (
                <p className="text-body-sm text-muted">
                  Join this group in the header to contribute personal campaign funds, vote for the
                  head, and receive member payouts. Domestic companies you run can still contribute
                  below without joining.
                </p>
              )}

              {myCorps.length > 0 && (
                <div className="space-y-1 pt-2">
                  <PacSectionHeader
                    title="Companies you run"
                    meta={String(myCorps.length)}
                    help={`Domestic companies can make a one-time gift or set a recurring target up to ${Math.round(rules.corpTargetPercentCap * 10000) / 100}% of cash or ${formatPacMoney(rules.corpTargetMax, countryId)}/turn. Companies do not receive member payouts.`}
                  />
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
                </div>
              )}
            </div>
          )}
        </div>

        <div>
          <PacSectionHeader
            title="Top donors & voting power"
            meta={
              detail.contributions.length > 0
                ? `${detail.contributions.length} donor${detail.contributions.length === 1 ? "" : "s"} · ${formatPacMoney(totalDonated, countryId)} total`
                : "0 donors"
            }
            help="Total cumulative contributions set each donor's share of voting power."
          />
          {detail.contributions.length === 0 ? (
            <p className="py-4 text-body-sm text-muted">No contributions recorded yet.</p>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full border-collapse text-body-sm">
                <thead>
                  <tr className="border-b border-card-border text-muted">
                    <th className="py-1.5 pr-3 text-left font-medium uppercase tracking-wider">
                      Donor
                    </th>
                    <th className="px-3 py-1.5 text-left font-medium uppercase tracking-wider">
                      Type
                    </th>
                    <th className="px-3 py-1.5 text-right font-medium uppercase tracking-wider">
                      Given
                    </th>
                    <th className="px-3 py-1.5 text-right font-medium uppercase tracking-wider">
                      Power
                    </th>
                    <th className="py-1.5 pl-3 text-right font-medium uppercase tracking-wider">
                      Last
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {detail.contributions.map((entry) => (
                    <tr
                      key={`${entry.kind}:${entry.id}`}
                      className="border-b border-card-border/40 last:border-b-0"
                    >
                      <td className="whitespace-nowrap py-2 pr-3">
                        <PacEntityLink kind={entry.kind} id={entry.id} name={entry.name} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted">
                        {contributionKindLabel(entry.kind)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-foreground">
                        {formatPacMoney(entry.amount, countryId)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-muted">
                        {formatPercent(entry.share * 100, 1)}
                      </td>
                      <td className="whitespace-nowrap py-2 pl-3 text-right font-mono tabular-nums text-muted">
                        T{entry.lastTurn}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <aside className="h-fit space-y-6 rounded-xl border border-card-border bg-card p-5">
        <div>
          <PacSectionHeader title="Group rules & limits" />
          <dl className="pt-1">
            <PacKVRow
              label="Contribution range"
              value={`${formatPacMoney(rules.minContribution, countryId)} to ${formatPacMoney(rules.maxContribution, countryId)}`}
            />
            <PacKVRow
              label="Corporate target cap"
              value={`${formatPacMoney(rules.corpTargetMax, countryId)}/turn`}
              hint={`max ${Math.round(rules.corpTargetPercentCap * 10000) / 100}%`}
            />
            <PacKVRow
              label="Sway offer range"
              value={`${formatPacMoney(rules.minSwayOffer, countryId)} to ${formatPacMoney(rules.maxSwayOffer, countryId)}`}
            />
            <PacKVRow label="Max offers per bill" value={String(rules.maxSwayOffersPerBill)} />
            <PacKVRow
              label="Election ad cap"
              value={`${formatPacMoney(rules.perRaceSpendCap, countryId)}/race`}
            />
            <PacKVRow
              label="Head control"
              value={
                group.sponsored
                  ? "Sponsor-controlled"
                  : `> ${formatPercent(rules.headChangeThreshold * 100, 0)} power`
              }
              mono={!group.sponsored}
            />
          </dl>
          {group.alignedSectorTypes.length > 0 && (
            <div className="border-t border-card-border/50 pt-2.5 text-body-sm">
              <div className="text-muted">Aligned industries</div>
              <div className="mt-1 text-foreground">
                {group.alignedSectorTypes.map((sector) => policyAreaLabel(sector)).join(", ")}
              </div>
            </div>
          )}
        </div>

        <div>
          <PacSectionHeader
            title="Recent disclosures"
            actions={
              <button
                type="button"
                onClick={onOpenLedger}
                className="text-body-sm font-medium text-primary-ink hover:underline"
              >
                Full ledger
              </button>
            }
          />
          {detail.ledger.length === 0 ? (
            <p className="pt-2.5 text-body-sm text-muted">No financial disclosures yet.</p>
          ) : (
            <div className="divide-y divide-card-border/50 pt-1">
              {detail.ledger.slice(0, 5).map((entry) => {
                const signedAmount = entry.direction === "debit" ? -entry.amount : entry.amount;
                const partyLabel = entry.targetName ?? entry.actorName ?? "System";
                return (
                  <div
                    key={entry.id}
                    className="flex items-baseline justify-between gap-3 py-2 text-body-sm"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-foreground">
                        {ledgerTypeLabel(entry.type)}
                      </div>
                      <div className="truncate text-muted">
                        T{entry.turn} · {partyLabel}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 font-mono font-medium tabular-nums ${
                        entry.direction === "credit" ? "text-success" : "text-foreground"
                      }`}
                    >
                      {formatPacMoney(signedAmount, countryId, { signed: true })}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
