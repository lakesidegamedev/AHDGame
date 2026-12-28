import { electionRegionUrl } from "@/lib/urls";
import { CDN_LOGO_URL } from "@/lib/images/staticCdnAssets";
import type { Metadata } from "next";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { Election } from "@/lib/db/types/election";
import type { State } from "@/lib/db/types/state";
import { canonicalRegionId } from "@/lib/constants/countries";
import { getSiteUrl } from "@/lib/siteMetadata";
import { redirect } from "next/navigation";
import { downBallotRedirectTarget } from "@/lib/elections/downBallotRedirect";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionsCollection } from "@/lib/db/repositories/elections";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";

interface LayoutProps {
  children: React.ReactNode;
  params: Promise<{ id: string; code: string; stateId: string }>;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string; code: string; stateId: string }>;
}): Promise<Metadata> {
  const { id, code, stateId } = await params;
  if (!ObjectId.isValid(id)) return {};

  const db = await getDb();
  const election = await electionsCollection(db).findOne(
    { _id: new ObjectId(id) },
    { projection: { electionType: 1, cycle: 1, countryId: 1 } }
  );
  if (!election) return {};

  // Resolve the region's display name - the raw param may be a compact code
  // (BUD) or a full prefixed id (HU_BUD), neither of which belongs in copy.
  const countryId = code.toUpperCase() as CountryId;
  const electionCountry = (election.countryId ?? countryId) as CountryId;
  const typeLabel = `${formatElectionTypeLabel(election.electionType, electionCountry)} Election`;
  // `states._id` is globally unique across countries, so the id alone is a
  // sufficient (and Filter<State>-typed) lookup for the raw URL param.
  const state = await statesCollection(db).findOne(
    { _id: canonicalRegionId(countryId, stateId.toUpperCase()) },
    { projection: { name: 1 } }
  );
  const regionName = state?.name ?? formatRaceRegion(stateId.toUpperCase(), countryId);
  const countryName = getCountryDisplayName(countryId);
  const title = `${typeLabel} - ${regionName} | A House Divided`;
  const description = `Regional results for the ${typeLabel.toLowerCase()} in ${regionName}, ${countryName} - county / district breakdown.`;
  const url = `${getSiteUrl()}${electionRegionUrl(id, code, stateId)}`;

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      type: "website",
      url,
      images: [{ url: CDN_LOGO_URL, width: 512, height: 512, alt: "A House Divided" }],
    },
    twitter: { card: "summary", title, description, images: [CDN_LOGO_URL] },
  };
}

/** A down-ballot race's region view is Campaign Manager's map; the presidency stays here. */
export default async function ElectionRegionLayout({ children, params }: LayoutProps) {
  const { id } = await params;
  const elsewhere = await downBallotRedirectTarget(await getDb(), id);
  if (elsewhere) redirect(elsewhere);
  return <>{children}</>;
}
