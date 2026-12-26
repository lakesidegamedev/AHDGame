import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { notFound } from "next/navigation";
import { getGameStateCore } from "@/lib/gameState";
import { getDb } from "@/lib/mongodb";
import { resolveCountryIdentity } from "@/lib/country/countryIdentity";
import { loadMapOverview } from "@/lib/api/commands/map/overview/handlers";
import { USA_GEO_URL } from "@/lib/maps/usaGeometry";
import { mapVariantFor } from "@/lib/world/mapVariant";
import CountryMapClient from "./CountryMapClient";

interface Props {
  params: Promise<{ code: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { code } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!Object.hasOwn(COUNTRY_CONFIGS, countryId)) notFound();
  const gameState = await getGameStateCore();
  const { name } = await resolveCountryIdentity(await getDb(), countryId, gameState?.preset);

  return {
    title: `${name} Map | A House Divided`,
    description: `Interactive electoral map of ${name}`,
  };
}

export default async function CountryMapPage({ params }: Props) {
  const { code } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!Object.hasOwn(COUNTRY_CONFIGS, countryId)) notFound();
  const config = getCountryClientConfig(countryId);
  let initialMapData: Awaited<ReturnType<typeof loadMapOverview>> | null = null;
  try {
    const db = await getDb();
    initialMapData = db ? await loadMapOverview(db, countryId) : null;
  } catch {
    initialMapData = null;
  }
  return (
    <CountryMapClient
      countryId={countryId}
      usaGeometryUrl={mapVariantFor(countryId) === "us" ? USA_GEO_URL : undefined}
      config={{ id: config.id, name: config.name, overviewPath: config.overviewPath }}
      initialMapData={initialMapData}
    />
  );
}
