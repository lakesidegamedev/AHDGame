import { SupplyExpirationBanner } from "@/components/budget/SupplyExpirationBanner";
import { getDb } from "@/lib/mongodb";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { loadNationalSupplyExpirationSummary } from "@/lib/appropriations/expiration";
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
  const db = await getDb();
  const [preset, appropriationsStart] = await Promise.all([
    getGameStatePresetOrDefault(db),
    resolveAppropriationsStartTurn(),
  ]);
  const expiration =
    appropriationsStart !== null ? await loadNationalSupplyExpirationSummary(db, countryId) : null;
  return (
    <>
      {expiration && (
        <div className="mx-auto max-w-7xl px-4 pt-5 sm:px-6">
          <SupplyExpirationBanner expiration={expiration} />
        </div>
      )}
      <NationalBudgetClient
        useVotingDocket={expiration != null}
        countryId={countryId}
        labels={COUNTRY_LABELS[labelsKey]}
        treasuryIdentity={getTreasuryIdentity(countryId, preset)}
        executiveLabel={COUNTRY_DISPLAY_LABELS[countryId].executiveLabel}
      />
    </>
  );
}
