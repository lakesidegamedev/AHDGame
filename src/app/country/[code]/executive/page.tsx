import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { COUNTRY_CONFIGS, getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getCountryState } from "@/lib/countryState";
import { getExecutiveIdentity } from "@/lib/constants/institutionIdentity";
import { getExecutiveTermLimit } from "@/lib/elections/executiveTermLimits";
import { getDb } from "@/lib/mongodb";
import { getGameStatePreset, getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import WhiteHouseClient from "@/app/whitehouse/WhiteHouseClient";
import { LeaderLegacyPanel } from "@/components/government/LeaderLegacyPanel";
import { SupplyDocketLink } from "@/components/budget/SupplyDocketLink";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import { ParliamentaryExecutiveHub } from "./ParliamentaryExecutiveHub";
import { OnePartyExecutiveHub } from "./OnePartyExecutiveHub";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ code: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { code } = await params;
  const id = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[id]) return { title: "Executive not found | A House Divided" };
  const db = await getDb();
  const [runtime, preset] = await Promise.all([getCountryState(db, id), getGameStatePreset(db)]);
  const config = getCountryConfig(id, preset);
  const isReformedPresidential =
    runtime.governmentType === "presidential" && config.governmentType !== "presidential";
  const title =
    runtime.governmentType === "presidential"
      ? isReformedPresidential
        ? "Office of the President"
        : config.executiveLabel || `${config.executiveTitle} & Government`
      : `${config.executiveTitle} & Government`;
  return {
    title: `${title} | A House Divided`,
    description: `${config.name} executive leadership and cabinet.`,
  };
}

/**
 * Executive hub dispatch keyed on the RUNTIME government type (countryState),
 * not the country id or the static config, so a regime conversion flips the
 * page on the next load — matching what generateMetadata above already
 * promises ("White House" appearing after a country converts to
 * presidential):
 * - parliamentaryMonarchy / parliamentaryRepublic → ParliamentaryExecutiveHub
 *   (per-country copy from getParliamentaryExecutiveSurface)
 * - onePartyState → OnePartyExecutiveHub (per-country copy from
 *   getOnePartyExecutiveSurface)
 * - presidential → the White House surface, country-scoped (the US also keeps
 *   its /whitehouse alias)
 */
export default async function ExecutivePage({ params }: PageProps) {
  const { code } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) notFound();

  const db = await getDb();
  const [runtime, appropriationsStart, preset] = await Promise.all([
    getCountryState(db, countryId),
    resolveAppropriationsStartTurn(db),
    getGameStatePresetOrDefault(db),
  ]);
  const config = getCountryConfig(countryId, preset);
  const appropriationsEnabled = appropriationsStart !== null;

  if (
    runtime.governmentType === "parliamentaryMonarchy" ||
    runtime.governmentType === "parliamentaryRepublic"
  ) {
    return (
      <>
        <SupplyDocketLink countryId={countryId} enabled={appropriationsEnabled} />
        <ParliamentaryExecutiveHub countryId={countryId} />
        <LeaderLegacyPanel countryCode={countryId} />
      </>
    );
  }

  if (runtime.governmentType === "onePartyState") {
    return (
      <>
        <SupplyDocketLink countryId={countryId} enabled={appropriationsEnabled} />
        <OnePartyExecutiveHub countryId={countryId} />
        <LeaderLegacyPanel countryCode={countryId} />
      </>
    );
  }

  // presidential — the only remaining government type.
  return (
    <>
      <SupplyDocketLink countryId={countryId} enabled={appropriationsEnabled} />
      <WhiteHouseClient
        countryId={countryId}
        // The shell no longer imports the registry: the page already holds the
        // full config, so the four display strings ride in as props instead.
        chrome={{
          countryName: config.name,
          governmentType: runtime.governmentType,
          executiveIdentity: (() => {
            const baseIdentity = getExecutiveIdentity(countryId, preset);
            if (config.governmentType === "presidential") return baseIdentity;
            return {
              ...baseIdentity,
              glyph: "PR",
              registry: `${config.name} · Executive Office`,
              title: "Office of the President",
              titleEn: undefined,
            };
          })(),
          executiveTermLimit: getExecutiveTermLimit(countryId),
          isUs: countryHasFeature("usUi", config.id),
          legislatureName: config.legislature.name,
          legislaturePath: config.legislature.path,
          upperChamberShort: config.legislature.upperChamber?.shortName ?? "Senate",
        }}
      />
      <LeaderLegacyPanel countryCode={countryId} />
    </>
  );
}
