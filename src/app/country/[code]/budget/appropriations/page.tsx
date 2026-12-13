import { notFound } from "next/navigation";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import { canonicalRegionId, COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { SupplyDocket } from "./SupplyDocket";

export const dynamic = "force-dynamic";

export default async function AppropriationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ state?: string | string[] }>;
}) {
  if ((await resolveAppropriationsStartTurn()) === null) notFound();
  const [{ code }, { state }] = await Promise.all([params, searchParams]);
  const countryId = code.toUpperCase() as CountryId;
  if (!Object.hasOwn(COUNTRY_CONFIGS, countryId) || Array.isArray(state) || state === "")
    notFound();
  const stateId = state ? canonicalRegionId(countryId, state) : undefined;
  return <SupplyDocket key={stateId ?? countryId} countryId={countryId} stateId={stateId} />;
}
