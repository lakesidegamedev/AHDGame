import type { Metadata } from "next";
import { getDb } from "@/lib/mongodb";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";

interface Props {
  params: Promise<{ code: string }>;
  children: React.ReactNode;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { code } = await params;
  const id = code.toUpperCase() as CountryId;
  const preset = await getGameStatePreset(await getDb()).catch(() => undefined);
  const config = getCountryConfig(id, preset);
  const countryName = config?.name ?? "Unknown Country";
  const legislatureName = config?.legislature?.name ?? "Legislature";
  return {
    title: `${legislatureName} | ${countryName}`,
    description: `View the composition and members of ${countryName}'s ${legislatureName} in the political simulation. Track bills, leadership, and seat distribution.`,
  };
}

export default function LegislatureLayout({ children }: { children: React.ReactNode }) {
  return children;
}
