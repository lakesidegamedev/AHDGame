import { SupplyDocketLink } from "@/components/budget/SupplyDocketLink";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import type { Metadata } from "next";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { COUNTRY_DISPLAY_LABELS } from "@/lib/constants/countryDisplayLabels";
import { getTreasuryIdentity } from "@/lib/constants/treasuryIdentity";
import { publicPageMetadata } from "@/lib/siteMetadata";
import { COUNTRY_LABELS } from "./BudgetLabels";
import { NationalBudgetClient } from "./NationalBudgetClient";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ code: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { code } = await params;
  const id = code.toUpperCase() as CountryId;
  const config = COUNTRY_CONFIGS[id];
  if (!config) {
    return { title: "National budget | A House Divided" };
  }
  return publicPageMetadata({
    title: `National Budget | ${config.name} | A House Divided`,
    description: `National revenue, spending, and fiscal indicators for ${config.name} in A House Divided, updated as the hourly simulation advances.`,
    pathname: `/country/${code}/budget`,
  });
}

export default async function NationalBudgetPage({ params }: PageProps) {
  const { code } = await params;
  const normalizedCode = code.toUpperCase();
  const countryId = Object.hasOwn(COUNTRY_DISPLAY_LABELS, normalizedCode)
    ? (normalizedCode as CountryId)
    : "US";
  const labelsKey = Object.hasOwn(COUNTRY_LABELS, countryId)
    ? (countryId as keyof typeof COUNTRY_LABELS)
    : "US";
  const appropriationsEnabled = (await resolveAppropriationsStartTurn()) !== null;
  return (
    <>
      <SupplyDocketLink countryId={countryId} enabled={appropriationsEnabled} />
      <NationalBudgetClient
        countryId={countryId}
        labels={COUNTRY_LABELS[labelsKey]}
        treasuryIdentity={getTreasuryIdentity(countryId)}
        executiveLabel={COUNTRY_DISPLAY_LABELS[countryId].executiveLabel}
      />
    </>
  );
}
