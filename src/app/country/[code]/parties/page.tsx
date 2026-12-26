import { Suspense } from "react";
import type { Metadata } from "next";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";
import { loadCountryParties } from "@/lib/parties/queries/countryParties";
import { generateMetadata as generatePartiesMetadata } from "./layout";
import PartiesClient from "./PartiesClient";

export function generateMetadata(props: { params: Promise<{ code: string }> }): Promise<Metadata> {
  return generatePartiesMetadata(props);
}

async function SeededParties({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const countryId = code.toUpperCase() as CountryId;
  const data = COUNTRY_CONFIGS[countryId]
    ? await getDb()
        .then((db) => loadCountryParties(db, countryId, { includeOrg: true }))
        .catch(() => null)
    : null;

  return <PartiesClient initialParties={data?.parties} initialOrgParties={data?.orgParties} />;
}

export default function PartiesPage({ params }: { params: Promise<{ code: string }> }) {
  return (
    <Suspense fallback={<PartiesClient />}>
      <SeededParties params={params} />
    </Suspense>
  );
}
