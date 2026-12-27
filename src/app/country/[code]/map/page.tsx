import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { notFound } from "next/navigation";
import { getGameStateCore } from "@/lib/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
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
  let regionMode: "full" | "rp" | undefined;
  try {
    const db = await getDb();
    if (db) {
      const [overview, gsDoc] = await Promise.all([
        loadMapOverview(db, countryId),
        gameStateCollection<{ _id: string; regionMode?: "full" | "rp" }>(db).findOne(
          { _id: "current" },
          { projection: { regionMode: 1 } }
        ),
      ]);
      initialMapData = overview;
      regionMode = gsDoc?.regionMode;
    }
  } catch {
    initialMapData = null;
  }
  const usaGeoUrl =
    mapVariantFor(countryId) === "us"
      ? regionMode === "rp"
        ? "/usa-rp-regions.json"
        : USA_GEO_URL
      : undefined;
  return (
    <CountryMapClient
      countryId={countryId}
      usaGeometryUrl={usaGeoUrl}
      config={{ id: config.id, name: config.name, overviewPath: config.overviewPath }}
      initialMapData={initialMapData}
      regionMode={regionMode}
    />
  );
}
