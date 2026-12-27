import { Suspense } from "react";
import { notFound } from "next/navigation";
import { LeaderLegacyPanel } from "@/components/government/LeaderLegacyPanel";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { getDb } from "@/lib/mongodb";
import { getPartyDetail } from "@/lib/parties/queries/partyDetail";
import { PartyHubPage } from "./PartyHubPage";
import { PartyPageSkeleton } from "./PartyPageSkeleton";

export default function PartyPage({ params }: { params: Promise<{ code: string; id: string }> }) {
  return (
    <Suspense fallback={<PartyPageSkeleton />}>
      <PartyPageContent params={params} />
    </Suspense>
  );
}

async function PartyPageContent({ params }: { params: Promise<{ code: string; id: string }> }) {
  const { code, id } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) notFound();
  const db = await getDb();
  const party = await findPartyBySequentialId(db, id, countryId);
  if (!party) notFound();
  const initialParty = await getPartyDetail(db, party);

  return (
    <>
      <PartyHubPage
        scope={{
          kind: "national",
          countryCode: code,
          partyId: id,
        }}
        initialParty={initialParty}
      />
      <Suspense fallback={null}>
        <LeaderLegacyPanel countryCode={code} partyId={id} title="Leader legacies for this party" />
      </Suspense>
    </>
  );
}
