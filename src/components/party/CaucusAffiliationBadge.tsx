import Link from "next/link";
import { partyUrl } from "@/lib/urls";
import type { CaucusAffiliation } from "@/lib/caucus/affiliations";

export function CaucusAffiliationBadge({
  affiliation,
  countryId,
  partyId,
  canViewCaucus,
}: {
  affiliation: CaucusAffiliation;
  countryId: string;
  partyId: string;
  canViewCaucus: boolean;
}) {
  const label = `Caucus: ${affiliation.name}`;
  const className =
    "inline-flex rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted";
  return canViewCaucus ? (
    <Link
      className={className}
      href={`${partyUrl(countryId, partyId)}?tab=caucuses&caucus=${encodeURIComponent(affiliation.slug)}`}
    >
      {label}
    </Link>
  ) : (
    <span className={className}>{label}</span>
  );
}
