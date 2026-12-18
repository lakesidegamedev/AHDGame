"use client";

import { useState } from "react";
import Image from "next/image";
import { PartyLogo } from "@/components/PartyLogo";
import { UnionEmblem } from "@/components/unions/UnionEmblem";
import type { CountryId } from "@/lib/constants/countriesCore";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { groupInitials } from "@/lib/pacs/labels";
import { establishedGroupLogoUrl } from "@/lib/pacs/logos";

export interface GroupLogoSponsor {
  kind: "party" | "union";
  id: string;
  name: string;
  href: string;
  color: string | null;
  logoUrl: string | null;
  sectorType: string | null;
}

interface PoliticalGroupLogoProps {
  name: string;
  kind: string;
  policyArea: string;
  sourceKey?: string | null;
  logoUrl?: string | null;
  sponsor?: GroupLogoSponsor | null;
  countryId?: string;
  size?: "sm" | "md" | "lg";
}

const BOX_SIZES = {
  sm: "h-10 w-10 text-body-sm",
  md: "h-12 w-12 text-body",
  lg: "h-16 w-16 text-body-lg",
} as const;

const IMAGE_PX = {
  sm: 40,
  md: 48,
  lg: 64,
} as const;

const PARTY_SIZES = {
  sm: "h-8 w-8",
  md: "h-10 w-10",
  lg: "h-14 w-14",
} as const;

const ACCENT_TOKENS = ["--primary", "--info", "--success", "--warning", "--gold"] as const;

function accentFor(name: string, policyArea: string): string {
  let hash = 0;
  const input = `${name}|${policyArea}`;
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 31 + input.charCodeAt(index)) | 0;
  }
  return ACCENT_TOKENS[Math.abs(hash) % ACCENT_TOKENS.length];
}

export function PoliticalGroupLogo({
  name,
  kind,
  policyArea,
  sourceKey,
  logoUrl,
  sponsor,
  countryId,
  size = "md",
}: PoliticalGroupLogoProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (kind === "party" && sponsor?.kind === "party") {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-card-border bg-white p-1 ${BOX_SIZES[size]}`}
        aria-hidden
      >
        <PartyLogo
          partyId={sponsor.id}
          partyColor={sponsor.color ?? "var(--primary)"}
          size={PARTY_SIZES[size]}
          logoUrl={sponsor.logoUrl}
          countryId={countryId as CountryId | undefined}
        />
      </span>
    );
  }

  if (kind === "union" && sponsor?.kind === "union") {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-card-border bg-white p-1 ${BOX_SIZES[size]}`}
        aria-hidden
      >
        <UnionEmblem
          name={sponsor.name}
          logoUrl={sponsor.logoUrl}
          sectorType={sponsor.sectorType ?? policyArea}
          size={size}
          framed={false}
        />
      </span>
    );
  }

  const resolvedLogo = logoUrl || establishedGroupLogoUrl(sourceKey, name);
  if (resolvedLogo && failedSrc !== resolvedLogo) {
    const px = IMAGE_PX[size];
    return (
      <span
        aria-hidden
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-card-border bg-white p-1 ${BOX_SIZES[size]}`}
      >
        <Image
          key={resolvedLogo}
          src={resolvedLogo}
          alt=""
          width={px}
          height={px}
          sizes="64px"
          className="h-full w-full object-contain"
          unoptimized={bypassNextImageOptimization(resolvedLogo)}
          onError={() => setFailedSrc(resolvedLogo)}
        />
      </span>
    );
  }

  const accent = accentFor(name, policyArea);
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-xl border font-semibold tracking-tight ${BOX_SIZES[size]}`}
      style={{
        color: `var(${accent})`,
        backgroundColor: `color-mix(in srgb, var(${accent}) 14%, var(--card))`,
        borderColor: `color-mix(in srgb, var(${accent}) 50%, var(--card-border))`,
      }}
    >
      {groupInitials(name)}
    </span>
  );
}
