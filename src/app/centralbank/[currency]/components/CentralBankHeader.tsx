"use client";

import type { ReactNode } from "react";
import { CountryFlag } from "@/components/CountryFlag";
import { HeroImage } from "@/components/HeroImage";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { InstitutionIdentity } from "@/lib/constants/institutionIdentity";

/**
 * The central bank's header band: the page's one surface change. The bank's
 * photo when it has one, then the bank's name as a plain title with its
 * registry line and chair beneath, the prime rate on the right, and a row of
 * figures along the bottom edge.
 *
 * A plain counterpart of the shared `InstitutionMasthead`, which the
 * executive, policy and trade pages keep: no brand gradient, seal or gold
 * accent lines here.
 */
export function CentralBankHeader({
  identity,
  countryId,
  heroImage,
  details,
  primeRate,
  figures,
}: {
  identity: InstitutionIdentity;
  countryId?: CountryId;
  heroImage?: { src: string; alt: string } | null;
  /** Chair, term and intervention status, as one line of text under the title. */
  details?: ReactNode;
  primeRate: string;
  /** The figures row along the bottom of the band. */
  figures: ReactNode;
}) {
  return (
    <header className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
      {heroImage && (
        <div className="relative h-[88px] w-full sm:h-[116px]">
          <HeroImage
            src={heroImage.src}
            alt={heroImage.alt}
            fill
            className="object-cover object-center"
            sizes="(max-width: 1280px) 100vw, 1280px"
            priority
          />
        </div>
      )}

      <div className="flex flex-col gap-3 px-5 pt-4 sm:flex-row sm:items-end sm:justify-between sm:px-6">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
            {countryId && (
              <CountryFlag
                country={countryId}
                size="sm"
                className="shrink-0 rounded-[2px]"
                aria-hidden="true"
              />
            )}
            <span>{identity.registry}</span>
          </div>
          <h1 className="mt-1 break-words text-display font-bold tracking-tight text-foreground sm:text-display sm:leading-tight">
            {identity.title}
            {identity.titleEn && (
              <span className="ml-3 align-middle text-heading font-semibold text-muted">
                {identity.titleEn}
              </span>
            )}
          </h1>
          {details && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-body text-foreground">
              {details}
            </div>
          )}
        </div>
        <div className="shrink-0 sm:text-right">
          <div className="text-body-sm font-semibold uppercase tracking-[0.06em] text-muted">
            Prime rate
          </div>
          <div className="font-mono text-heading font-bold tabular-nums text-foreground">
            {primeRate}
          </div>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-px border-t border-card-border bg-card-border sm:grid-cols-3 lg:grid-cols-5 [&>*]:bg-card [&>*]:px-5 [&>*]:py-3.5 sm:[&>*]:px-6 [&>*:last-child:nth-child(odd)]:col-span-2 sm:[&>*:last-child:nth-child(odd)]:col-span-1">
        {figures}
      </div>
    </header>
  );
}
