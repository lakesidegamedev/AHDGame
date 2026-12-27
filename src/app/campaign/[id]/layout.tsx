import { CDN_LOGO_URL } from "@/lib/images/staticCdnAssets";
import type { Metadata } from "next";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { Campaign } from "@/lib/db/types/campaign";
import type { Election } from "@/lib/db/types/election";
import type { NPP } from "@/lib/db/types/npp";
import { getSiteUrl } from "@/lib/siteMetadata";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";

interface LayoutProps {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}

function describeElection(
  election: Pick<Election, "electionType" | "state" | "countryId"> | null
): string {
  if (!election) return "Election";
  const countryId = (election.countryId ?? "US") as CountryId;
  const typeLabel = `${formatElectionTypeLabel(election.electionType, countryId)} Election`;
  const isNationwide =
    !election.state ||
    election.state.toUpperCase() === countryId.toUpperCase() ||
    ["president", "commons", "snap_commons", "primeMinister"].includes(election.electionType);
  const stateStr = isNationwide ? "" : ` - ${formatRaceRegion(election.state, countryId)}`;
  return `${typeLabel}${stateStr}`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  if (!ObjectId.isValid(id)) return {};

  const db = await getDb();
  const campaign = await campaignsCollection(db).findOne(
    { _id: new ObjectId(id) },
    { projection: { electionId: 1, candidateId: 1, candidateIsNPP: 1 } }
  );
  if (!campaign) return {};

  const [election, candidate, npp] = await Promise.all([
    electionsCollection(db).findOne(
      { _id: campaign.electionId },
      { projection: { electionType: 1, state: 1, countryId: 1 } }
    ),
    campaign.candidateIsNPP
      ? Promise.resolve(null)
      : charactersCollection(db).findOne(
          { _id: campaign.candidateId },
          { projection: { name: 1, avatarUrl: 1 } }
        ),
    campaign.candidateIsNPP
      ? nppsCollection(db).findOne(
          { _id: campaign.candidateId },
          { projection: { name: 1, avatarUrl: 1 } }
        )
      : Promise.resolve(null),
  ]);

  const candidateName = candidate?.name ?? npp?.name ?? "Candidate";
  const electionLabel = describeElection(election);
  const title = `${candidateName} · ${electionLabel} Campaign HQ | A House Divided`;
  const description = `${candidateName}'s campaign for ${electionLabel}. Fundraising, ground game, and polling.`;
  const url = `${getSiteUrl()}/campaign/${id}`;
  const image = candidate?.avatarUrl ?? npp?.avatarUrl ?? CDN_LOGO_URL;

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      type: "article",
      url,
      images: [{ url: image, width: 512, height: 512, alt: candidateName }],
    },
    twitter: { card: "summary", title, description, images: [image] },
  };
}

export default function CampaignLayout({ children }: LayoutProps) {
  return <>{children}</>;
}
