import { type Metadata } from "next";
import { Suspense } from "react";
import { RegionPageSkeleton, RegionTabsSkeleton } from "./RegionPageSkeleton";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/mongodb";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameState } from "@/lib/db/types/gameState";
import type { State } from "@/lib/db/types/state";
import type { StateDemographics } from "@/lib/db/types/demographics";
import {
  canonicalRegionId,
  COUNTRY_CONFIGS,
  getCountryConfig,
  getRegionalBillAssentTitleForState,
  getRegionalExecutiveOfficeKey,
  type CountryId,
} from "@/lib/constants/countries";
import { UK_REGIONS, UK_NATIONS } from "@/lib/countries/uk/data/ukRegionDirectory";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { isOnboardingDismissed } from "@/lib/onboarding/checklist";
import { OnboardingStepTracker } from "@/components/onboarding/OnboardingStepTracker";
import { resolveOfficeAccess } from "@/lib/governorOffice/access";
import { isRegionalConditionsOverviewEnabled } from "@/lib/states/conditions/featureFlag";
import { formatPopulation, formatGDP } from "@/lib/utils/formatters";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import { getRegionCensusData } from "@/lib/seeds/regionCensusData";
import { regionUrl as buildRegionUrl, regionApprovalUrl, countryUrl } from "@/lib/urls";
import { StatePageTabs } from "@/components/StatePageTabs";
import { RegionHeader } from "@/components/state/RegionHeader";
import { activeSpecialEconomicZone } from "@/lib/nationalization/specialEconomicZone";
import { SenateAppointmentButton } from "@/components/governors/SenateAppointmentButton";
import { getVacantUSSenateClasses } from "@/lib/governors/senateVacancy";
import { getBucketProfileForRegion } from "@/lib/demographics/bucketProfile";
import { loadProfileLegislativePriorities } from "@/lib/demographics/legislativePriorities/overrides";
import { priorityWorldContext } from "@/lib/demographics/legislativePriorities/rules";
import { STATE_FLAGS, getStateDescriptor, STATE_MOTTOS } from "@/lib/constants";
import { IE_REGION_CONSTITUENT_COUNCILS } from "@/lib/countries/ie/data/ireland";
import { resolveRegionBannerImage } from "@/lib/constants/regionBanner";
import UKRegionClient from "@/app/uk/region/[regionId]/UKRegionClient";
import { getStateOverview } from "@/lib/states/overview/getStateOverview";
import { getStateRegLedger } from "@/lib/states/overview/getStateRegLedger";
import { isSameCountry } from "@/lib/api/sameCountry";
import {
  toIsoStringOrNull,
  getRegionState,
  getCountryParties,
  getRegionStatePartyOrgRows,
  electorateProjectionPartiesFromDocs,
  getUserData,
  getCurrentPartyNav,
  getRegionDemographics,
  getRegionTurnout,
  getStatePartyBudgets,
  getRegionPartyOrg,
  getRegionGovernmentApproval,
  getRegionPlayers,
  getRegionPlayerCount,
  serializeRegionPlayers,
  getRegionNPPs,
  getRegionOfficials,
  serializePartyOrg,
} from "./regionData";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getRegionOfficialBuckets } from "@/lib/legislature/chamberOfficeType";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { demographicDefaultsCollection } from "@/lib/db/repositories/demographicDefaults";
import { loadCountryLeanScale } from "@/lib/regionLean/loadCountryLeanScale";
import { regionLeanDisplay } from "@/lib/regionLean/scale";

interface Props {
  params: Promise<{ code: string; id: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { code, id: rawRegionParam } = await params;
  const id = canonicalRegionId(code.toUpperCase(), rawRegionParam);
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) return {};

  if (countryId === COUNTRY_CONFIGS.UK.id) {
    const region = UK_REGIONS.find((r) => r.id === id.toUpperCase());
    if (!region) return {};
    return {
      title: `${region.name} | United Kingdom | A House Divided`,
      description: `${region.name} — ${region.constituencies} Westminster constituencies`,
    };
  }

  const stateId = id;
  const state = await getRegionState(stateId, countryId);
  if (!state) return {};
  const config = getCountryConfig(countryId);
  return {
    title: `${state.name} | ${config.name} | A House Divided`,
    description: `${state.name} — ${config.regionLabel}`,
  };
}

// ── UK rendering path ──

async function renderUKRegion(regionCode: string) {
  const region = UK_REGIONS.find((r) => r.id === regionCode);
  if (!region) notFound();

  const stateId = regionCode;
  // Wave 1: independent region, party, config, and world-clock reads.
  const db = await getDb();
  const [
    state,
    userData,
    players,
    demographicsData,
    approvalData,
    turnoutData,
    countryParties,
    partyOrgRows,
    ukGameState,
    ukGameConfig,
    ukDemographicDefaults,
  ] = await Promise.all([
    getRegionState(stateId, "UK"),
    getAuthUserWithCharacter(),
    getRegionPlayers(stateId, "UK"),
    getRegionDemographics(stateId, "UK"),
    getRegionGovernmentApproval(stateId, "UK"),
    getRegionTurnout(stateId, "UK"),
    getCountryParties("UK"),
    getRegionStatePartyOrgRows(stateId, "UK"),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { preset: 1, currentYear: 1, startingYear: 1, currentTurn: 1 } }
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { regionalConditionsOverviewEnabled: 1 } }
    ),
    demographicDefaultsCollection(db).findOne(
      { _id: stateId },
      { projection: { layer1PositionOverrides: 1, layer1TurnoutOverrides: 1 } }
    ),
  ]);

  const ukActivePreset = ukGameState?.preset ?? DEFAULT_SEED_PRESET;
  const ukPriorityContext = priorityWorldContext(ukGameState);

  // Wave 2: reuse preloaded parties, statePartyOrg rows, state, and gameState.
  const [officials, npps, partyOrg, overview, currentParty, ukBucketProfile, ukOfficeCanManage] =
    await Promise.all([
      getRegionOfficials(stateId, "UK", countryParties),
      getRegionNPPs(stateId, "UK", countryParties),
      getRegionPartyOrg(stateId, "UK", { rows: partyOrgRows, parties: countryParties }),
      getStateOverview(
        db,
        { countryId: "UK", stateId },
        {
          partyOrgRows,
          parties: countryParties,
          stateDoc: state,
          gameStateDoc: ukGameState ?? null,
        }
      ),
      getCurrentPartyNav(userData?.character, countryParties),
      loadProfileLegislativePriorities(
        db,
        getBucketProfileForRegion(
          "UK",
          stateId,
          ukActivePreset,
          null,
          ukPriorityContext.yearContext,
          ukDemographicDefaults?.layer1PositionOverrides,
          ukDemographicDefaults?.layer1TurnoutOverrides
        ),
        "UK",
        stateId,
        ukPriorityContext.priorityYear
      ),
      userData?.character?._id
        ? resolveOfficeAccess(db, "UK", stateId, userData.character._id).then((a) => a.canManage)
        : Promise.resolve(false),
    ]);

  const { demographics } = demographicsData;
  const governmentApproval = approvalData?.approval ?? null;
  const approvalBase = approvalData?.baseApproval ?? null;
  const approvalModifiers = approvalData?.modifiers ?? [];

  const nation = UK_NATIONS.find((n) => n.id === region.nationId) ?? null;

  let calculatedLeans =
    state?.cachedEconomicLean != null && state.cachedSocialLean != null
      ? {
          economicLean: state.cachedEconomicLean,
          socialLean: state.cachedSocialLean,
        }
      : null;
  const isZeroed = calculatedLeans?.economicLean === 0 && calculatedLeans?.socialLean === 0;
  if (!calculatedLeans || isZeroed) {
    calculatedLeans =
      state?.cachedEconomicLean !== undefined && state?.cachedSocialLean !== undefined
        ? { economicLean: state.cachedEconomicLean, socialLean: state.cachedSocialLean }
        : { economicLean: 0, socialLean: 0 };
  }

  const serializedState = state
    ? {
        _id: state._id,
        countryId: state.countryId,
        name: state.name,
        population: state.population,
        gdp: state.gdp,
        houseDistricts: state.houseDistricts,
        cachedEconomicLean: state.cachedEconomicLean,
        cachedSocialLean: state.cachedSocialLean,
      }
    : null;

  const serializedDemographics = demographics
    ? { ...demographics, lastUpdated: toIsoStringOrNull(demographics.lastUpdated) }
    : null;

  const serializedPartyOrg = serializePartyOrg(partyOrg, false);

  const censusData = getRegionCensusData("UK", stateId, ukActivePreset);

  const serializedMps = officials.map((o) => ({
    _id: o._id.toString(),
    characterId: o.characterId?.toString() ?? null,
    nppId: o.nppId?.toString() ?? null,
    sequentialId: o.characterSequentialId ?? o.nppSequentialId ?? null,
    characterName: o.characterName,
    party: o.party,
    partyAbbreviation: o.partyAbbreviation,
    partyColor: o.partyColor,
    avatarUrl: o.avatarUrl,
    borderKey: o.borderKey ?? null,
    tintColor: o.tintColor ?? null,
    isNPP: o.isNPP ?? false,
    seatsHeld: o.seatsHeld,
    officeType: o.officeType,
  }));

  const serializedPlayers = serializeRegionPlayers(players);

  const sortedNPPs = [...npps].sort(
    (a, b) => (b.politicalInfluence || 0) - (a.politicalInfluence || 0)
  );
  const serializedNPPs = sortedNPPs.map((npp) => ({
    _id: npp._id.toString(),
    name: npp.name,
    party: npp.party,
    homeState: npp.homeState,
    politicalInfluence: npp.politicalInfluence || 0,
    currentOffice: npp.currentOffice,
    avatarUrl: npp.avatarUrl || null,
    borderKey: npp.borderKey ?? null,
    tintColor: npp.tintColor ?? null,
    partyName: npp.partyName,
    partyColor: npp.partyColor,
  }));

  // Devolved executive: First Minister of SCO/WAL/NIR or Mayor of LON
  // (recycled `governor` officeType). English non-London regions resolve
  // to null and the chip hides — see `regionalExecutive.ts`.
  const ukExecutiveLabel = getRegionalBillAssentTitleForState("UK", stateId);
  const ukExecutiveOfficeKey = getRegionalExecutiveOfficeKey("UK");
  const ukExecutiveRow = officials.find((o) => o.officeType === ukExecutiveOfficeKey) ?? null;
  const serializedUKExecutive = ukExecutiveRow
    ? {
        _id: ukExecutiveRow._id.toString(),
        characterId: ukExecutiveRow.characterId?.toString() ?? null,
        characterName: ukExecutiveRow.characterName ?? null,
        nppId: ukExecutiveRow.nppId?.toString() ?? null,
      }
    : null;
  // English non-London regions have no devolved executive — hide the chip.
  const showUKExecutive =
    countryHasFeature("scoUi", stateId) ||
    countryHasFeature("walUi", stateId) ||
    stateId === "NIR" ||
    stateId === "LON";

  const regionalConditionsOverviewEnabled = await isRegionalConditionsOverviewEnabled(ukGameConfig);

  const viewerPartyIdForRegion = isSameCountry(userData?.character, { countryId: "UK" })
    ? (userData?.character?.party ?? null)
    : null;

  return (
    <Suspense fallback={<RegionPageSkeleton />}>
      <UKRegionClient
        region={region}
        nation={nation}
        state={serializedState}
        demographics={serializedDemographics}
        censusData={censusData}
        partyOrg={serializedPartyOrg}
        calculatedLeans={calculatedLeans}
        governmentApproval={governmentApproval}
        approvalBase={approvalBase}
        approvalModifiers={approvalModifiers}
        turnoutData={turnoutData}
        bucketProfile={ukBucketProfile}
        userHomeState={userData?.character?.homeState}
        userCountryId={userData?.character?.countryId}
        currentParty={currentParty}
        isAdmin={userData?.isAdmin ?? false}
        mps={serializedMps}
        players={serializedPlayers}
        npps={serializedNPPs}
        overview={overview}
        executive={showUKExecutive ? serializedUKExecutive : null}
        executiveLabel={showUKExecutive ? ukExecutiveLabel : null}
        canManageOffice={ukOfficeCanManage}
        viewerPartyId={viewerPartyIdForRegion}
        regionalConditionsOverviewEnabled={regionalConditionsOverviewEnabled}
        approvalModifiersForOverview={approvalModifiers}
      />
    </Suspense>
  );
}

// ── Non-UK rendering path (US / CA / DE) ──

async function renderGenericRegion(countryId: CountryId, regionCode: string) {
  const stateId = regionCode;
  const db = await getDb();

  // Wave 1: state (cached with generateMetadata) plus all independent region,
  // party, config, world-clock, SEZ, and lean-scale reads.
  const [
    state,
    userData,
    approvalData,
    players,
    playerCount,
    demographicsData,
    turnoutData,
    partyBudgetsByPartyId,
    countryParties,
    partyOrgRows,
    gameStateDoc,
    gameConfig,
    demographicDefaults,
    leanScale,
    specialEconomicZoneStateId,
  ] = await Promise.all([
    getRegionState(stateId, countryId),
    getUserData(),
    getRegionGovernmentApproval(stateId, countryId),
    getRegionPlayers(stateId, countryId),
    getRegionPlayerCount(stateId, countryId),
    getRegionDemographics(stateId, countryId),
    getRegionTurnout(stateId, countryId),
    getStatePartyBudgets(db, countryId, stateId),
    getCountryParties(countryId),
    getRegionStatePartyOrgRows(stateId, countryId),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { preset: 1, currentYear: 1, startingYear: 1, currentTurn: 1 } }
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { regionalConditionsOverviewEnabled: 1 } }
    ),
    demographicDefaultsCollection(db).findOne(
      { _id: stateId },
      { projection: { layer1PositionOverrides: 1, layer1TurnoutOverrides: 1 } }
    ),
    loadCountryLeanScale(db, countryId),
    activeSpecialEconomicZone(db, countryId),
  ]);
  if (!state) notFound();

  const activePreset = gameStateDoc?.preset ?? DEFAULT_SEED_PRESET;
  const priorityContext = priorityWorldContext(gameStateDoc);
  const regionalConditionsOverviewEnabled = await isRegionalConditionsOverviewEnabled(gameConfig);
  const regionParties = electorateProjectionPartiesFromDocs(countryParties);

  // Wave 2: reuse preloaded parties, statePartyOrg rows, state, and gameState.
  const [
    officials,
    npps,
    partyOrg,
    overview,
    regLedger,
    currentParty,
    officeCanManage,
    bucketProfile,
    rawSenateVacancies,
  ] = await Promise.all([
    getRegionOfficials(stateId, countryId, countryParties),
    getRegionNPPs(stateId, countryId, countryParties),
    getRegionPartyOrg(stateId, countryId, { rows: partyOrgRows, parties: countryParties }),
    getStateOverview(
      db,
      { countryId, stateId },
      {
        partyOrgRows,
        parties: countryParties,
        stateDoc: state,
        gameStateDoc: gameStateDoc ?? null,
      }
    ),
    getStateRegLedger(db, { countryId, stateId }, { rows: partyOrgRows, parties: countryParties }),
    getCurrentPartyNav(userData?.character, countryParties),
    userData?.character?._id
      ? resolveOfficeAccess(db, countryId, state._id, userData.character._id).then(
          (access) => access.canManage
        )
      : Promise.resolve(false),
    loadProfileLegislativePriorities(
      db,
      getBucketProfileForRegion(
        countryId,
        stateId,
        activePreset,
        null,
        priorityContext.yearContext,
        demographicDefaults?.layer1PositionOverrides,
        demographicDefaults?.layer1TurnoutOverrides
      ),
      countryId,
      stateId,
      priorityContext.priorityYear
    ),
    countryId === COUNTRY_CONFIGS.US.id && userData?.character?._id
      ? getVacantUSSenateClasses(db, stateId)
      : Promise.resolve([]),
  ]);

  const governmentApproval = approvalData?.approval ?? null;
  const approvalBaseScore = approvalData?.baseApproval ?? null;
  const approvalModifiers = approvalData?.modifiers ?? [];
  const { demographics } = demographicsData;

  // Calculate state leans from demographics or fallback to legacy/cached values
  let calculatedLeans =
    state.cachedEconomicLean != null && state.cachedSocialLean != null
      ? {
          economicLean: state.cachedEconomicLean,
          socialLean: state.cachedSocialLean,
        }
      : null;
  const isZeroed = calculatedLeans?.economicLean === 0 && calculatedLeans?.socialLean === 0;

  if (!calculatedLeans || isZeroed) {
    if (state.cachedEconomicLean !== undefined && state.cachedSocialLean !== undefined) {
      calculatedLeans = {
        economicLean: state.cachedEconomicLean,
        socialLean: state.cachedSocialLean,
      };
    } else if (countryId === COUNTRY_CONFIGS.US.id) {
      // Fallback: derive from 2020 election margin (US only)
      const { ELECTION_2020_MARGIN, marginToLean } = await import("@/lib/data/2020ElectionResults");
      const margin = ELECTION_2020_MARGIN[state._id];
      const lean = margin !== undefined ? marginToLean(margin) : 0;
      calculatedLeans = { economicLean: lean, socialLean: lean };
    } else {
      calculatedLeans = { economicLean: 0, socialLean: 0 };
    }
  }

  // Serialize officials — pick the country's regional chief executive
  // (governor in US/JP, Minister-President in DE, First Minister or
  // Mayor of London in UK).
  const regionalExecutiveOfficeKey = getRegionalExecutiveOfficeKey(countryId);
  const governor = officials.find((o) => o.officeType === regionalExecutiveOfficeKey) ?? null;
  const regionalExecutiveLabel =
    countryId === COUNTRY_CONFIGS.US.id && governor?.isActing
      ? "Acting Governor"
      : getRegionalBillAssentTitleForState(countryId, stateId);
  const governorDisplayName = governor?.characterName;
  const viewerCharacterId = userData?.character?._id;
  const senateVacancies =
    countryId === COUNTRY_CONFIGS.US.id &&
    viewerCharacterId &&
    governor?.characterId?.equals(viewerCharacterId)
      ? rawSenateVacancies
      : [];

  const serializedGovernor = governor
    ? {
        _id: governor._id.toString(),
        characterId: governor.characterId?.toString() ?? null,
        characterName: governorDisplayName ?? null,
        party: governor.party ?? null,
        partyAbbreviation: governor.partyAbbreviation ?? null,
        partyColor: governor.partyColor ?? null,
        avatarUrl: governor.avatarUrl ?? null,
        borderKey: governor.borderKey ?? null,
        tintColor: governor.tintColor ?? null,
        isNPP: governor.isNPP ?? false,
        nppId: governor.nppId?.toString() ?? null,
        characterSequentialId: governor.characterSequentialId ?? null,
        nppSequentialId: governor.nppSequentialId ?? null,
      }
    : null;

  // Map country-specific office types to the generic officials buckets.
  // Chamber keys are not always the stored officeType (DD volkskammer vs
  // volkskammerDeputy, CN npc vs npcDelegate) — getRegionOfficialBuckets
  // unions both so seated deputies actually appear (ticket #1121).
  const countryConfig = getCountryConfig(countryId);

  // Party-lean label and centred tones for the header and demographics tab.
  const leanDisplay = calculatedLeans
    ? regionLeanDisplay(leanScale, calculatedLeans.economicLean, calculatedLeans.socialLean)
    : null;
  const { senatorTypes, houseRepTypes, stateSenatorTypes } = getRegionOfficialBuckets(countryId);

  const serializeOfficial = (o: (typeof officials)[number]) => ({
    _id: o._id.toString(),
    countryId: o.countryId,
    state: o.state,
    officeType: o.officeType,
    senateClass: o.senateClass,
    chamberClass: o.chamberClass,
    district: o.district,
    constituency: o.constituency,
    constituencyId: o.constituencyId,
    seatsHeld: o.seatsHeld,
    characterId: o.characterId?.toString() || null,
    nppId: o.nppId?.toString() || null,
    characterName: o.characterName,
    party: o.party,
    partyAbbreviation: o.partyAbbreviation,
    partyColor: o.partyColor,
    partyName: o.partyName,
    avatarUrl: o.avatarUrl,
    borderKey: o.borderKey ?? null,
    tintColor: o.tintColor ?? null,
    isNPP: o.isNPP ?? false,
    isActing: o.isActing,
    isAppointment: o.isAppointment,
    seatSource: o.seatSource,
    whipWithdrawn: o.whipWithdrawn,
    electedAt: o.electedAt,
    termEnds: o.termEnds,
    characterSequentialId: o.characterSequentialId ?? null,
    nppSequentialId: o.nppSequentialId ?? null,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  });

  const serializedState = {
    _id: state._id,
    countryId: state.countryId,
    name: state.name,
    population: state.population,
    votingEligiblePopulation: state.votingEligiblePopulation,
    gdp: state.gdp,
    houseDistricts: state.houseDistricts,
    cachedEconomicLean: state.cachedEconomicLean,
    cachedSocialLean: state.cachedSocialLean,
    sectorSpecializations: state.sectorSpecializations,
    topSectorsCache: state.topSectorsCache,
  } as State;

  const serializedOfficials = {
    senators: officials.filter((o) => senatorTypes.has(o.officeType)).map(serializeOfficial),
    houseReps: officials.filter((o) => houseRepTypes.has(o.officeType)).map(serializeOfficial),
    stateSenators: officials
      .filter((o) => stateSenatorTypes.has(o.officeType))
      .map(serializeOfficial),
    governor: serializedGovernor,
  };

  const serializedPlayers = serializeRegionPlayers(players);

  const serializedDemographics = demographics
    ? {
        ...demographics,
        lastUpdated: toIsoStringOrNull(demographics.lastUpdated),
      }
    : null;

  const serializedPartyOrg = serializePartyOrg(partyOrg, true);

  const sortedNPPs = [...npps].sort(
    (a, b) => (b.politicalInfluence || 0) - (a.politicalInfluence || 0)
  );
  const serializedNPPs = sortedNPPs.map((npp) => ({
    _id: npp._id.toString(),
    name: npp.name,
    party: npp.party,
    homeState: npp.homeState,
    politicalInfluence: npp.politicalInfluence || 0,
    currentOffice: npp.currentOffice,
    avatarUrl: npp.avatarUrl || null,
    borderKey: npp.borderKey ?? null,
    tintColor: npp.tintColor ?? null,
    partyName: npp.partyName,
    partyColor: npp.partyColor,
  }));

  const regionUrl = buildRegionUrl(countryId, regionCode);

  // Party sequentialIds collide across countries, so a foreign viewer's
  // party id can map onto a same-id local party. Treat the viewer as
  // unaffiliated for this region when they belong to a different country.
  // (`isSameCountry` resolves a missing country to "US", preserving legacy
  // US characters.)
  const viewerPartyIdForRegion = isSameCountry(userData?.character, { countryId })
    ? (userData?.character?.party ?? null)
    : null;
  const isSpecialEconomicZone = specialEconomicZoneStateId === stateId;

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-7xl min-w-0 overflow-x-hidden px-4 sm:px-8 lg:px-12 py-8 sm:py-12 space-y-10">
        <RegionHeader
          regionId={state._id}
          regionName={state.name}
          countryId={countryId}
          countryName={countryConfig.name}
          countryHref={countryUrl(countryId)}
          regionHref={regionUrl}
          descriptor={getStateDescriptor(state._id, countryConfig.regionLabel)}
          flagSrc={STATE_FLAGS[state._id] ? `/api/flags/${state._id}` : null}
          bannerSrc={resolveRegionBannerImage(countryId, state._id, state.bannerImage) ?? null}
          population={formatPopulation(state.population)}
          gdp={formatGDP(state.gdp, getCurrencyPrefix(countryId, undefined, activePreset))}
          districts={{
            label: `${countryConfig.legislature?.lowerChamber?.shortName ?? "House"} districts`,
            count: state.houseDistricts,
          }}
          leans={calculatedLeans}
          leanDisplay={leanDisplay}
          approval={
            governmentApproval != null
              ? {
                  value: governmentApproval,
                  base: approvalBaseScore ?? governmentApproval,
                  modifiers: approvalModifiers,
                  href: regionApprovalUrl(countryId, stateId),
                }
              : null
          }
          executiveLabel={regionalExecutiveLabel}
          executive={serializedGovernor}
          officeHref={officeCanManage || userData?.isAdmin ? `${regionUrl}/office` : null}
          legislature={
            countryConfig.subNationalChamber
              ? {
                  href: regionUrl + "/legislature",
                  label: countryConfig.subNationalChamber.name,
                }
              : null
          }
          motto={STATE_MOTTOS[state._id] ?? null}
          comprising={
            countryHasFeature("ieUi", countryId)
              ? (IE_REGION_CONSTITUENT_COUNCILS[state._id] ?? null)
              : null
          }
          relocate={{
            userHomeState: userData?.character?.homeState,
            userCountryId: userData?.character?.countryId,
          }}
          currentParty={currentParty}
        />

        {isSpecialEconomicZone && (
          <div className="rounded-xl border border-card-border bg-card px-4 py-3 text-body">
            <strong>Special Economic Zone</strong>
            <p className="text-muted">
              Foreign operations in this province are protected from nationalization.
            </p>
          </div>
        )}

        {senateVacancies.length > 0 && (
          <section
            aria-labelledby="senate-vacancy-title"
            className="mb-6 rounded-xl border border-card-border bg-card p-4"
          >
            <h2 id="senate-vacancy-title" className="mb-2 text-heading font-semibold">
              US Senate vacancies
            </h2>
            <ul className="space-y-2">
              {senateVacancies.map((senateClass) => (
                <li key={senateClass} className="flex flex-wrap items-center justify-between gap-2">
                  <span>Class {senateClass}</span>
                  <SenateAppointmentButton state={stateId} senateClass={senateClass} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Tabbed Content */}
        <Suspense fallback={<RegionTabsSkeleton />}>
          <StatePageTabs
            state={serializedState}
            officials={serializedOfficials}
            players={serializedPlayers}
            playerCount={playerCount}
            npps={serializedNPPs}
            demographics={serializedDemographics}
            censusData={getRegionCensusData(countryId, state._id, activePreset)}
            calculatedLeans={calculatedLeans}
            regionParties={regionParties}
            leanDisplay={leanDisplay}
            partyOrg={serializedPartyOrg}
            turnoutData={turnoutData}
            bucketProfile={bucketProfile}
            isAdmin={userData?.isAdmin ?? false}
            overview={overview}
            viewerPartyId={viewerPartyIdForRegion}
            partyBudgetsByPartyId={partyBudgetsByPartyId}
            regLedger={regLedger}
            regionalConditionsOverviewEnabled={regionalConditionsOverviewEnabled}
            approvalModifiersForOverview={approvalModifiers}
            regionGovernmentApproval={governmentApproval}
            regionApprovalBase={approvalBaseScore}
          />
        </Suspense>
      </div>
    </div>
  );
}

// ── Page component ──

/**
 * Whether to record the "scout-state" onboarding step for this viewer: this is
 * the viewer's own home region, checklist not dismissed, and the step not yet
 * stored.
 */
async function shouldTrackScoutState(countryId: CountryId, regionCode: string): Promise<boolean> {
  try {
    const authData = await getAuthUserWithCharacter();
    const character = authData?.character;
    if (!character) return false;
    if (character.countryId !== countryId || character.homeState !== regionCode) return false;
    if (isOnboardingDismissed(character)) return false;
    return character.onboarding?.steps?.["scout-state"] === undefined;
  } catch {
    return false;
  }
}

export default async function RegionPage({ params }: Props) {
  const { code, id: rawRegionParam } = await params;
  const id = canonicalRegionId(code.toUpperCase(), rawRegionParam);
  const countryId = code.toUpperCase() as CountryId;

  if (!COUNTRY_CONFIGS[countryId]) notFound();

  const regionCode = id.toUpperCase();

  const [page, trackScoutState] = await Promise.all([
    countryId === COUNTRY_CONFIGS.UK.id
      ? renderUKRegion(regionCode)
      : renderGenericRegion(countryId, regionCode),
    shouldTrackScoutState(countryId, regionCode),
  ]);

  return (
    <>
      {trackScoutState && <OnboardingStepTracker step="scout-state" />}
      {page}
    </>
  );
}
