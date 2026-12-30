import { BillDiscussionPanel } from "@/components/bills/BillDiscussionPanel";
import { SupplyDocketLink } from "@/components/budget/SupplyDocketLink";
import { SupplyExpirationBanner } from "@/components/budget/SupplyExpirationBanner";
import { NationalImpeachmentAction } from "@/components/legislation/NationalImpeachmentAction";
import { NationalPartyBillAction } from "@/components/legislation/NationalPartyBillAction";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { CHAMBER_HERO, type ChamberTab } from "@/app/congress/components/CongressConstants";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import { loadNationalSupplyExpirationSummary } from "@/lib/appropriations/expiration";
import { loadCongressLeaders } from "@/lib/congress/queries/loadCongressLeaders";
import { loadCongressMembers } from "@/lib/congress/queries/loadCongressMembers";
import { getAuthUser } from "@/lib/auth";
import { COUNTRY_CONFIGS, getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { getLiveLowerChamberSeats } from "@/lib/legislature/lowerChamberSeats";
import { bgAssemblyName } from "@/lib/countries/bg/rules/assemblyTransition";
import { getCountryConfigForRuntime } from "@/lib/constants/countries";
import LegislatureClient from "./LegislatureClient";
import { USLegislatureClient } from "./USLegislatureClient";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ chamber?: string | string[] }>;
}

async function bgLegislaturePresentation(): Promise<{ name: string; seats: number }> {
  const db = await getDb();
  const [preset, country, seats] = await Promise.all([
    getGameStatePreset(db),
    countryGameStatesCollection<{
      _id: string;
      bgOrdinaryAssemblySinceTurn?: number;
      bgGrandAssemblyContinuationSinceTurn?: number;
      bgConstitution1991SinceTurn?: number;
      bgGrandAssemblyDissolutionSinceTurn?: number;
    }>(db).findOne(
      { _id: "BG" },
      { projection: { bgOrdinaryAssemblySinceTurn: 1, bgGrandAssemblyContinuationSinceTurn: 1 } }
    ),
    getLiveLowerChamberSeats(db, "BG"),
  ]);
  return {
    name: bgAssemblyName(preset, country?.bgOrdinaryAssemblySinceTurn, country ?? undefined),
    seats,
  };
}

async function ruLegislaturePresentation(): Promise<{
  name: string;
  seats: number;
  generic: boolean;
  ruColdWarRepublicRegions: boolean;
  lowerChamberKey: string;
  lowerChamberName: string;
  lowerChamberDescription: string;
  upperChamber?: {
    name: string;
    seats: number;
    description: string;
    elected?: boolean;
  };
  governmentTypeLabel: string;
  descriptor: string;
}> {
  const db = await getDb();
  const [preset, country] = await Promise.all([
    getGameStatePreset(db),
    countryGameStatesCollection<{
      _id: string;
      ruColdWarRepublicRegions?: boolean;
      ruSovietSuccessionSinceTurn?: number;
      ruProvisionalCongressSeats?: number;
      ruPresidencySinceTurn?: number;
      ruCongressDissolvedSinceTurn?: number;
      ruFederalAssemblySinceTurn?: number;
    }>(db).findOne({ _id: "RU" }),
  ]);
  const config = getCountryConfigForRuntime("RU", preset, country);
  const generic = preset === "1991-default";
  const seats = generic
    ? await getLiveLowerChamberSeats(db, "RU")
    : config.legislature.lowerChamber.seats;
  return {
    name: config.legislature.name,
    seats,
    generic,
    ruColdWarRepublicRegions:
      country?.ruColdWarRepublicRegions === true &&
      (preset === "1953-default" || preset === "1979-default"),
    lowerChamberKey: config.legislature.lowerChamber.key,
    lowerChamberName: config.legislature.lowerChamber.name,
    lowerChamberDescription: config.legislature.lowerChamber.description,
    upperChamber: config.legislature.upperChamber
      ? {
          name: config.legislature.upperChamber.name,
          seats: config.legislature.upperChamber.seats,
          description: config.legislature.upperChamber.description,
          elected: config.legislature.upperChamber.elected,
        }
      : undefined,
    governmentTypeLabel: config.governmentTypeLabel,
    descriptor: config.descriptor,
  };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { code } = await params;
  const id = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[id]) return { title: "Legislature not found" };
  const preset = await getGameStatePreset(await getDb()).catch(() => undefined);
  const config = getCountryConfig(id, preset);
  if (countryHasFeature("bgUi", id)) {
    const { name, seats } = await bgLegislaturePresentation();
    return {
      title: name,
      description: `Bulgaria ${name}, ${seats} deputies`,
    };
  }
  if (countryHasFeature("ruUi", id)) {
    const { name, seats } = await ruLegislaturePresentation();
    return {
      title: name,
      description: `Russia ${name}, ${seats} lower-chamber seats`,
    };
  }
  return {
    title: config.legislature.name,
    description: `${config.name} ${config.legislature.name} — ${config.legislature.lowerChamber.seats} seats`,
  };
}

export default async function LegislaturePage({ params, searchParams }: PageProps) {
  const { code } = await params;
  const id = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[id]) notFound();
  const bgName = countryHasFeature("bgUi", id)
    ? (await bgLegislaturePresentation()).name
    : undefined;
  const ru = countryHasFeature("ruUi", id) ? await ruLegislaturePresentation() : undefined;
  const db = await getDb();
  const preset = await getGameStatePreset(db);
  const runtimeConfig = getCountryConfig(id, preset);
  const hungarianElectoralDecisions = countryHasFeature("huUi", id) && preset === "1991-default";
  const showUsCongress = countryHasFeature("usUi", id);
  const requestedChamber = showUsCongress ? (await searchParams).chamber : undefined;
  const initialChamberRaw = Array.isArray(requestedChamber)
    ? requestedChamber[0]
    : requestedChamber;
  const activeChamber: ChamberTab = initialChamberRaw === "house" ? "house" : "senate";
  const photo = CHAMBER_HERO[activeChamber].image;
  const [appropriationsStartTurn, usSeed] = await Promise.all([
    resolveAppropriationsStartTurn(),
    showUsCongress
      ? (async () => {
          const authUser = await getAuthUser().catch(() => null);
          const [chamberData, leadersRes] = await Promise.all([
            loadCongressMembers(db, id, activeChamber).catch(() => null),
            loadCongressLeaders(db, authUser?.isAdmin === true).catch(() => null),
          ]);
          return {
            chamberData,
            leaders: leadersRes
              ? leadersRes.leaders.map((l) => ({ ...l, isNPP: Boolean(l.isNPP) }))
              : null,
          };
        })()
      : Promise.resolve(null),
  ]);
  const appropriationsEnabled = appropriationsStartTurn !== null;
  const supplyExpiration =
    !showUsCongress && appropriationsEnabled
      ? await loadNationalSupplyExpirationSummary(db, id)
      : null;
  return (
    <>
      {showUsCongress && <link rel="preload" href={photo} as="image" fetchPriority="high" />}
      <div className="mx-auto max-w-7xl space-y-2 px-4 pt-3 sm:px-6 lg:px-8">
        <SupplyDocketLink countryId={id} enabled={appropriationsEnabled} />
        {supplyExpiration && <SupplyExpirationBanner expiration={supplyExpiration} />}
        <NationalPartyBillAction countryId={id} />
        <NationalImpeachmentAction countryId={id} />
        <details className="rounded-lg border border-card-border bg-card" key={id}>
          <summary className="cursor-pointer px-4 py-2 text-body-sm font-medium text-muted hover:text-foreground">
            Public floor discussion
          </summary>
          <div className="border-t border-card-border/70 px-4 py-3">
            <BillDiscussionPanel
              general
              apiBase={`/api/congress/bills/floor-${id}`}
              chamberLabel={ru?.name ?? bgName ?? runtimeConfig.legislature.name}
            />
          </div>
        </details>
      </div>
      {showUsCongress ? (
        <USLegislatureClient
          initialChamber={activeChamber}
          initialActiveChamberData={usSeed?.chamberData ?? null}
          initialLeaders={usSeed?.leaders ?? null}
        />
      ) : (
        <LegislatureClient
          countryId={id}
          preset={preset ?? undefined}
          legislatureName={ru?.name ?? bgName ?? runtimeConfig.legislature.name}
          overviewConfig={{
            governmentTypeLabel: runtimeConfig.governmentTypeLabel,
            descriptor: runtimeConfig.descriptor,
            lowerChamber: {
              key: runtimeConfig.legislature.lowerChamber.key,
              name: runtimeConfig.legislature.lowerChamber.name,
              seats: runtimeConfig.legislature.lowerChamber.seats,
              description: runtimeConfig.legislature.lowerChamber.description,
            },
            upperChamber: runtimeConfig.legislature.upperChamber
              ? {
                  key: runtimeConfig.legislature.upperChamber.key,
                  name: runtimeConfig.legislature.upperChamber.name,
                  seats: runtimeConfig.legislature.upperChamber.seats,
                  description: runtimeConfig.legislature.upperChamber.description,
                }
              : undefined,
          }}
          ruColdWarSeats={ru?.ruColdWarRepublicRegions ? ru.seats : undefined}
          generic={ru?.generic}
          lowerChamberKey={ru?.lowerChamberKey}
          ruModernConfig={
            ru && ru.lowerChamberKey !== "sovietOfTheUnion" && !ru.generic
              ? {
                  governmentTypeLabel: ru.governmentTypeLabel,
                  descriptor: ru.descriptor,
                  lowerChamber: {
                    name: ru.lowerChamberName,
                    seats: ru.seats,
                    description: ru.lowerChamberDescription,
                  },
                  upperChamber: ru.upperChamber,
                }
              : undefined
          }
          hungarianElectoralDecisions={hungarianElectoralDecisions}
          bulgarianConstitutionalDecision={
            countryHasFeature("bgUi", id) && preset === "1991-default"
          }
          romanianElectoralDecision={countryHasFeature("roUi", id) && preset === "1991-default"}
        />
      )}
    </>
  );
}
