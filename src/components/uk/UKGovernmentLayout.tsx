"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { PartyChip } from "@/app/congress/components/CongressShared";
import { fetchJson } from "@/lib/observability/fetchJson";
import { type CountryId } from "@/lib/constants/countriesCore";
import {
  COUNTRY_CLIENT_CONFIGS,
  getCountryClientConfig,
} from "@/lib/constants/countryClientConfig";
import {
  approvalApiUrl,
  approvalUrl,
  countryElectionsUrl,
  countryUrl,
  executiveUrl,
  legislatureUrl,
} from "@/lib/urls";
import { ApprovalTooltip } from "@/components/ApprovalTooltip";
import type { ActiveModifier } from "@/lib/utils/approvalModifiers";
import { useImperialPossessive } from "@/hooks/useImperialPossessive";
import {
  InstitutionMasthead,
  MastheadChip,
  MastheadStat,
} from "@/components/national/InstitutionMasthead";
import { getExecutiveIdentity } from "@/lib/constants/institutionIdentity";
import { getExecutiveSeal } from "@/lib/constants/executiveSeals";

export type UKGovernmentHeroProps = {
  image: string;
  alt: string;
  title: string;
  tagline: string;
  breadcrumbLast: string;
};

export interface UKGovernmentLayoutProps {
  pmSummary: {
    name: string | null;
    profileHref: string | null;
    avatarUrl?: string | null;
    borderKey?: string | null;
    tintColor?: string | null;
    isNPP?: boolean;
    partyName: string | null;
    partyColor: string | null;
    partyId: string | null;
  };
  pluralityParty: {
    partyName: string;
    partyColor: string;
    partyId: string;
  } | null;
  commonsLine: {
    seatsSupporting: number;
    threshold: number;
    isMinority: boolean;
    isPending?: boolean;
    lostMajority?: boolean;
    formationType?: "majority" | "coalition" | "minority" | "admin";
  };
  statusText: string;
  /** Override hero for Downing Street hub (`/country/uk/executive`) */
  hero?: Partial<UKGovernmentHeroProps>;
  /** `hub` omits the self-link to `/country/uk/executive` */
  quickLinksMode?: "default" | "hub";
  /** Country override — defaults to UK for backwards compat */
  countryId?: CountryId;
  /** World era preset so era-overridden names/identities render correctly. */
  preset?: string;
  children: React.ReactNode;
}

export function UKGovernmentLayout({
  pmSummary,
  pluralityParty,
  commonsLine,
  statusText,
  hero: heroOverrides,
  quickLinksMode = "default",
  countryId: countryIdProp,
  preset,
  children,
}: UKGovernmentLayoutProps) {
  const [approval, setApproval] = useState<number | null>(null);
  const [approvalModifiers, setApprovalModifiers] = useState<ActiveModifier[]>([]);
  const cid: CountryId = countryIdProp ?? COUNTRY_CLIENT_CONFIGS.UK.id;

  useEffect(() => {
    let cancelled = false;
    fetchJson<{ governmentApproval?: number; modifiers?: ActiveModifier[] }>(approvalApiUrl(cid), {
      feature: "uk-government-approval",
    })
      .catch(() => null)
      .then((json) => {
        if (cancelled) return;
        if (typeof json?.governmentApproval === "number") setApproval(json.governmentApproval);
        if (Array.isArray(json?.modifiers)) setApprovalModifiers(json.modifiers);
      });
    return () => {
      cancelled = true;
    };
  }, [cid]);
  const imperialPossessive = useImperialPossessive(cid);
  const config = getCountryClientConfig(cid, preset);
  const lowerChamberShort = config?.legislature?.lowerChamber?.shortName ?? "Commons";
  const legislatureName = config?.legislature?.name ?? "Parliament";
  const defaultHero = {
    image: "/api/images/hero/house-of-commons",
    alt: "House of Commons chamber",
    title: `${imperialPossessive} Government`,
    tagline: "Westminster executive, Commons confidence, and the composition of the House.",
    breadcrumbLast: "Government",
  };
  const hero = { ...defaultHero, ...heroOverrides };

  const statusLabel = (statusText ?? "").replace(/_/g, " ");
  const statusTone: "success" | "warning" =
    commonsLine.isPending || commonsLine.lostMajority || commonsLine.isMinority
      ? "warning"
      : "success";
  const seatsChip = commonsLine.isPending
    ? `${commonsLine.threshold} ${lowerChamberShort} seats needed for a majority`
    : `${commonsLine.seatsSupporting} supporting · ${commonsLine.threshold} needed for a majority`;
  const identity = getExecutiveIdentity(cid, preset);

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl overflow-x-hidden px-4 py-6 sm:px-6 sm:py-8">
        {/* S photo hero fused with the B identity band (locked composite). */}
        <div className="mb-8">
          <InstitutionMasthead
            countryId={cid}
            identity={identity}
            sealImage={getExecutiveSeal(cid, preset)}
            heroImage={{ src: hero.image, alt: hero.alt }}
            chips={
              <>
                <MastheadChip>
                  <span className="inline-flex items-center gap-1.5">
                    <span>{config?.executiveTitle ?? "Prime minister"}:</span>
                    {pmSummary.name && pmSummary.profileHref ? (
                      <Link
                        href={pmSummary.profileHref}
                        className="inline-flex items-center gap-1.5 font-medium underline-offset-2 hover:underline"
                      >
                        <Avatar
                          url={pmSummary.avatarUrl}
                          name={pmSummary.name}
                          size="h-5 w-5"
                          borderKey={pmSummary.borderKey}
                          tintColor={pmSummary.tintColor}
                          initialClassName="text-body-sm"
                        />
                        <span>{pmSummary.name}</span>
                        {pmSummary.isNPP && (
                          <span className="text-body-sm font-medium text-white/70">(NPP)</span>
                        )}
                      </Link>
                    ) : pmSummary.name ? (
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Avatar
                          url={pmSummary.avatarUrl}
                          name={pmSummary.name}
                          size="h-5 w-5"
                          borderKey={pmSummary.borderKey}
                          tintColor={pmSummary.tintColor}
                          initialClassName="text-body-sm"
                        />
                        <span>{pmSummary.name}</span>
                        {pmSummary.isNPP && (
                          <span className="text-body-sm font-medium text-white/70">(NPP)</span>
                        )}
                      </span>
                    ) : (
                      <span className="italic text-white/60">Vacant</span>
                    )}
                  </span>
                </MastheadChip>
                {pluralityParty && (
                  <MastheadChip>
                    <PartyChip
                      partyName={pluralityParty.partyName}
                      partyColor={pluralityParty.partyColor}
                      partyId={pluralityParty.partyId}
                      countryId={cid}
                    />
                  </MastheadChip>
                )}
                <MastheadChip tone="mono">{seatsChip}</MastheadChip>
                {statusLabel && <MastheadChip tone={statusTone}>{statusLabel}</MastheadChip>}
              </>
            }
            rightSlot={
              <MastheadStat
                label="Approval"
                value={
                  approval !== null ? (
                    <ApprovalTooltip
                      summary
                      approval={approval}
                      modifiers={approvalModifiers}
                      href={approvalUrl(cid)}
                    />
                  ) : (
                    "—"
                  )
                }
                accentSoft={identity.accentSoft}
              />
            }
          />
        </div>

        {/* Chamber composition charts live on the legislature pages — the
            masthead's seats chip carries the executive-relevant figure. */}
        <div className="mb-6 flex flex-wrap gap-2">
          <Link
            href={countryUrl(cid)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-card-border bg-card-elevated px-4 py-2 text-body-sm font-medium text-foreground card-hover"
          >
            <CountryFlag country={cid} size="sm" />
            <span>{config?.name ?? cid}</span>
          </Link>
          <Link
            href={countryElectionsUrl(cid)}
            className="rounded-lg border border-card-border bg-card-elevated px-4 py-2 text-body-sm font-medium text-foreground card-hover"
          >
            {lowerChamberShort} elections
          </Link>
          {quickLinksMode === "default" && (
            <Link
              href={executiveUrl(cid)}
              className="rounded-lg border border-card-border bg-card-elevated px-4 py-2 text-body-sm font-medium text-foreground card-hover"
            >
              Executive
            </Link>
          )}
          <Link
            href={legislatureUrl(cid)}
            className="rounded-lg border border-card-border bg-card-elevated px-4 py-2 text-body-sm font-medium text-foreground card-hover"
          >
            {legislatureName}
          </Link>
        </div>

        {children}
      </div>
    </div>
  );
}
