"use client";

import { compareHoldersByShares } from "@/lib/corporations/rules/holderOrder";
import { useState } from "react";
import Link from "next/link";
import type { CorporationDetail, ShareholderInfo } from "../CorporationPageTypes";
import { holderIdentityTag } from "./holderIdentity";
import { shareholderVotingPower, totalVotingPower } from "@/lib/corporations/superShares";
import {
  insiderConcentrationMultiplier,
  INSIDER_CONCENTRATION_THRESHOLD,
} from "@/lib/corporations/sharePriceFormula";
import { DenseSection, KVList, KVRow, SmallButton, TableScroll, Td, Th } from "../dense/DenseKit";
import { buildOwnershipSlices } from "../OwnershipDonut";
import { StackBar } from "../ledger/StackBar";

const PAGE_SIZE = 15;

interface MarketOverviewPanelProps {
  corporation: CorporationDetail;
  myCharacterId: string | null;
  corpId: string;
  onTrade?: () => void;
  onIssue?: () => void;
}

/** Ownership share as a number and a thin bar, so a long register scans by size. */
function PctBar({ pct }: { pct: number }) {
  return (
    <span className="inline-flex items-center justify-end gap-2">
      <span className="tabular-nums">{pct.toFixed(2)}%</span>
      <span
        aria-hidden
        className="hidden h-1 w-12 overflow-hidden rounded-sm bg-card-elevated sm:inline-block"
      >
        <span
          className="block h-full bg-foreground/60"
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </span>
    </span>
  );
}

function holderKind(sh: ShareholderInfo): string {
  if (sh.isFund) return "Index fund";
  if (sh.isNpp) return "NPP";
  if (sh.corporationId && !sh.characterId) return "Corporation";
  if (sh.isImperial) return "Imperial";
  return "Player";
}

function holderHref(sh: ShareholderInfo): string | null {
  if (sh.corporationId && !sh.characterId)
    return `/corporation/${sh.sequentialId ?? sh.corporationId}`;
  if (sh.isFund && sh.fundSlug) {
    return sh.fundScope === "country" && sh.fundCountryId
      ? `/stockmarket/${sh.fundCountryId.toLowerCase()}/fund/${sh.fundSlug}`
      : `/stockmarket/global/fund/${sh.fundSlug}`;
  }
  if (sh.isNpp || sh.isFund) return null;
  return `/character/${sh.sequentialId ?? sh.characterId}`;
}

/**
 * The market facts the header does not already show and the shareholder register.
 * CEO elections live on the Board tab. The price itself lives in the page header,
 * so it is not repeated here.
 */
export default function MarketOverviewPanel({
  corporation,
  myCharacterId,
  onTrade,
  onIssue,
}: MarketOverviewPanelProps) {
  const [page, setPage] = useState(0);

  // Insider concentration: the share price is discounted while the CEO holds
  // more than the threshold of a public corporation.
  const ceoEntry = corporation.ceoCharacterId
    ? corporation.shareholders.find((sh) => sh.characterId === corporation.ceoCharacterId)
    : undefined;
  const ceoOwnershipFraction =
    ceoEntry && corporation.totalShares > 0 ? ceoEntry.shares / corporation.totalShares : 0;
  const concPenaltyPct = Math.round(
    (1 - insiderConcentrationMultiplier(ceoOwnershipFraction, corporation.isPrivate ?? false)) * 100
  );
  const showConcPenalty =
    !corporation.isPrivate && ceoOwnershipFraction > INSIDER_CONCENTRATION_THRESHOLD;

  const totalShares = corporation.totalShares ?? 0;
  const sorted = corporation.shareholders.slice().sort(compareHoldersByShares);
  const hasFloat = (corporation.publicFloat ?? 0) > 0;
  const pendingIpo = corporation.pendingIpoShares ?? 0;
  const pendingIssuance = corporation.pendingShareIssuanceShares ?? 0;
  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const pageRows = sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  // The same slices as the Overview ring: top holders, the rest totalled, and
  // shares still on the market, in brand-colour shades.
  const ownershipSlices = buildOwnershipSlices(corporation, holderHref, myCharacterId);

  const superMultiplier = corporation.superShareMultiplier ?? 1;
  const dualClass = superMultiplier >= 2;
  const tvp = dualClass
    ? totalVotingPower(corporation as Parameters<typeof totalVotingPower>[0])
    : 0;
  const votingPct = (sh: ShareholderInfo) =>
    tvp > 0
      ? (shareholderVotingPower(
          corporation as Parameters<typeof shareholderVotingPower>[0],
          sh as Parameters<typeof shareholderVotingPower>[1]
        ) /
          tvp) *
        100
      : 0;

  return (
    <div className="space-y-6">
      <DenseSection
        title="Market"
        actions={
          <>
            {onTrade && (
              <SmallButton tone="primary" onClick={onTrade}>
                Trade
              </SmallButton>
            )}
            {onIssue && <SmallButton onClick={onIssue}>Issue shares</SmallButton>}
          </>
        }
      >
        <div className="grid gap-x-8 sm:grid-cols-2">
          <KVList>
            <KVRow label="Shares outstanding" value={totalShares.toLocaleString("en-US")} />
            <KVRow
              label="Public float"
              value={(corporation.publicFloat ?? 0).toLocaleString("en-US")}
              hint={
                totalShares > 0
                  ? `${(((corporation.publicFloat ?? 0) / totalShares) * 100).toFixed(2)}%`
                  : undefined
              }
            />
            {pendingIpo > 0 && (
              <KVRow
                label="Issuer shares on offer"
                value={pendingIpo.toLocaleString("en-US")}
                title="The company receives the proceeds as these shares are bought."
              />
            )}
            {pendingIssuance > 0 && (
              <KVRow
                label="Pending share issuance"
                value={pendingIssuance.toLocaleString("en-US")}
                hint="places on next turn"
                title="Approved share issuance waiting for the next turn tick to start placing onto the market."
              />
            )}
          </KVList>
          <KVList>
            {corporation.equityMarketPoolActive &&
              !corporation.isPrivate &&
              corporation.marketDepthShares != null && (
                <KVRow
                  label="Bid depth"
                  value={corporation.marketDepthShares.toLocaleString("en-US")}
                  hint="shares"
                  title="How many shares the market pool will buy at the bid this turn. It buys at most 5% of the company's value per turn across all sellers."
                />
              )}
            {dualClass && (
              <KVRow
                mono={false}
                label="Supershares"
                value={`${superMultiplier}x votes`}
                title="Founder shares carry this many votes each until sold."
              />
            )}
            {showConcPenalty && (
              <KVRow
                label="Insider concentration"
                value={<span className="text-warning">-{concPenaltyPct}% on price</span>}
                title={`The CEO holds ${(ceoOwnershipFraction * 100).toFixed(1)}%. Above ${INSIDER_CONCENTRATION_THRESHOLD * 100}% the share price is discounted.`}
              />
            )}
          </KVList>
        </div>
      </DenseSection>

      <DenseSection
        title="Shareholders"
        meta={`${sorted.length} holder${sorted.length === 1 ? "" : "s"}`}
        actions={
          pageCount > 1 ? (
            <>
              <SmallButton
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0}
                ariaLabel="Previous page"
              >
                Prev
              </SmallButton>
              <span className="text-body-sm tabular-nums text-muted">
                {page + 1} / {pageCount}
              </span>
              <SmallButton
                onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                disabled={page >= pageCount - 1}
                ariaLabel="Next page"
              >
                Next
              </SmallButton>
            </>
          ) : undefined
        }
      >
        {ownershipSlices.length > 0 && (
          <div className="pb-3 pt-1">
            <StackBar
              label={`Ownership: ${ownershipSlices
                .map((s) => `${s.label} ${s.pct.toFixed(1)}%`)
                .join(", ")}`}
              segments={ownershipSlices.map((s) => ({
                key: s.key,
                label: s.isYou ? `${s.label} (you)` : s.label,
                value: s.shares,
                display: `${s.pct.toFixed(1)}%`,
                color: s.color,
              }))}
            />
          </div>
        )}
        {sorted.length === 0 && !hasFloat ? (
          <p className="py-2 text-body-sm text-muted">No shareholders on record.</p>
        ) : (
          <TableScroll>
            <table className="w-full min-w-[560px] border-collapse">
              <thead>
                <tr>
                  <Th>Holder</Th>
                  <Th className="hidden sm:table-cell">Kind</Th>
                  <Th align="right">Shares</Th>
                  <Th align="right">Owned</Th>
                  {dualClass && (
                    <Th align="right" title="Share of all votes, counting supershares.">
                      Votes
                    </Th>
                  )}
                  <Th align="right">
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {page === 0 && hasFloat && (
                  <tr>
                    <Td className="text-foreground">Public float</Td>
                    <Td className="hidden text-muted sm:table-cell">Market</Td>
                    <Td align="right">{(corporation.publicFloat ?? 0).toLocaleString("en-US")}</Td>
                    <Td align="right">
                      <PctBar
                        pct={
                          totalShares > 0 ? ((corporation.publicFloat ?? 0) / totalShares) * 100 : 0
                        }
                      />
                    </Td>
                    {dualClass && (
                      <Td align="right" className="text-muted">
                        {tvp > 0
                          ? `${(((corporation.publicFloat ?? 0) / tvp) * 100).toFixed(2)}%`
                          : "n/a"}
                      </Td>
                    )}
                    <Td />
                    <Td align="right" numeric={false}>
                      {onTrade && (
                        <button
                          type="button"
                          onClick={onTrade}
                          className="text-body-sm text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground"
                        >
                          Buy
                        </button>
                      )}
                    </Td>
                  </tr>
                )}
                {pageRows.map((sh) => {
                  const pct = totalShares > 0 ? (sh.shares / totalShares) * 100 : 0;
                  const href = holderHref(sh);
                  const rowKey = sh.fundSlug ?? sh.corporationId ?? sh.characterId ?? sh.name;
                  return (
                    <tr key={rowKey} className="hover:bg-card-elevated/40">
                      <Td className="max-w-[14rem] truncate">
                        {href ? (
                          <Link href={href} className="text-foreground hover:underline">
                            {sh.name}
                          </Link>
                        ) : (
                          <span className="text-foreground">{sh.name}</span>
                        )}
                        {holderIdentityTag(sh) && (
                          <span className="ml-1.5 text-body-sm text-muted">
                            {holderIdentityTag(sh)}
                          </span>
                        )}
                        {sh.characterId != null && sh.characterId === myCharacterId && (
                          <span className="ml-1.5 text-body-sm text-muted">you</span>
                        )}
                        {sh.characterId != null &&
                          sh.characterId === corporation.ceoCharacterId && (
                            <span className="ml-1.5 text-body-sm text-muted">CEO</span>
                          )}
                      </Td>
                      <Td className="hidden text-muted sm:table-cell">{holderKind(sh)}</Td>
                      <Td align="right">{sh.shares.toLocaleString("en-US")}</Td>
                      <Td align="right">
                        <PctBar pct={pct} />
                      </Td>
                      {dualClass && (
                        <Td align="right" className="text-muted">
                          {votingPct(sh).toFixed(2)}%
                        </Td>
                      )}
                      <Td />
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>
        )}
      </DenseSection>
    </div>
  );
}
