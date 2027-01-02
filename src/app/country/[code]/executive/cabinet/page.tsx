import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";
import { getLiveGovernmentType } from "@/lib/government/liveGovernmentType";
import CabinetClient from "./CabinetClient";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ code: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { code } = await params;
  const id = code.toUpperCase() as CountryId;
  const config = COUNTRY_CONFIGS[id];
  if (!config) return { title: "Cabinet not found | A House Divided" };
  return {
    title: `Cabinet | ${config.name} | A House Divided`,
    description: `${config.name} cabinet positions and appointments.`,
  };
}

export default async function CabinetPage({ params }: PageProps) {
  const { code } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) notFound();

  // The LIVE system, so a country converted by constitutional reform lands on
  // its presidential cabinet room instead of the parliamentary roster of a
  // system it no longer has. Compiled config answers for every country no
  // reform has changed, which is most of them.
  const db = await getDb();
  const governmentType = await getLiveGovernmentType(db, countryId);

  return <CabinetClient countryId={countryId} governmentType={governmentType ?? undefined} />;
}
