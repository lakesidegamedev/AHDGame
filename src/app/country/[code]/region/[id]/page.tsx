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
  getUserData,
  getCurrentPartyNav,
  getRegionDemographics,
  getElectorateProjectionParties,
  getRegionTurnout,
  getStatePartyBudgets,
  getRegionPartyOrg,
  getRegionGovernmentApproval,
  getRegionPlayers,
  serializeRegionPlayers,
  getRegionNPPs,
  getRegionOfficials,
  serializePartyOrg,
} from "./regionData";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getRegionOfficialBuckets } from "@/lib/legislature/chamberOfficeType";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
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
  const db = await getDb();
  const state = await statesCollection(db).findOne({ _id: stateId, countryId: countryId });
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
  // Parallelize all independent data fetching
  const db = await getDb();
  const [
    state,
    userData,
    officials,
    players,
    npps,
    demographicsData,
    partyOrg,
    approvalData,
    turnoutData,
    overview,
    ukGameState,
    ukDemographicDefaults,
  ] = await Promise.all([
    getRegionState(stateId, "UK"),
    getAuthUserWithCharacter(),
    getRegionOfficials(stateId, "UK"),
    getRegionPlayers(stateId),
    getRegionNPPs(stateId, "UK"),
    getRegionDemographics(stateId, "UK"),
    getRegionPartyOrg(stateId, "UK"),
    getRegionGovernmentApproval(stateId, "UK"),
    getRegionTurnout(stateId, "UK"),
    getStateOverview(db, { countryId: "UK", stateId }),
    // Independent of every other query — batch it instead of a trailing RTT (O2).
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { preset: 1, currentYear: 1, startingYear: 1 } }
    ),
    demographicDefaultsCollection(db).findOne(
      { _id: stateId },
      { projection: { layer1PositionOverrides: 1, layer1TurnoutOverrides: 1 } }
    ),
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
        ...state,
        _id: state._id,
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
  const currentParty = await getCurrentPartyNav(userData?.character);

  const ukActivePreset = ukGameState?.preset ?? DEFAULT_SEED_PRESET;
  const ukPriorityContext = priorityWorldContext(ukGameState);
  const censusData = getRegionCensusData("UK", stateId, ukActivePreset);
  const ukBucketProfile = await loadProfileLegislativePriorities(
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
  );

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

  // Office-link visibility: holder OR authorized party officer of an NPP-held
  // First Minister's office (state Chair/Vice; national Chair/Vice when neither).
  const ukOfficeCanManage = userData?.character?._id
    ? (await resolveOfficeAccess(db, "UK", stateId, userData.character._id)).canManage
    : false;

  // Bug #0668: treat a viewer from another country as unaffiliated for this UK
  // region so cross-country party-id collisions don't surface party actions.
  const gameConfig = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { regionalConditionsOverviewEnabled: 1 } }
  );
  const regionalConditionsOverviewEnabled = await isRegionalConditionsOverviewEnabled(gameConfig);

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
  const state = await getRegionState(stateId, countryId);
  if (!state) notFound();

  // Parallelize all independent data fetching. gameState (preset) and gameConfig
  // are independent of every other query and of each other, so they join the
  // batch instead of bookending it with two extra sequential round trips (O2).
  const db = await getDb();
  const [
    userData,
    officials,
    approvalData,
    players,
    npps,
    demographicsData,
    partyOrg,
    turnoutData,
    overview,
    partyBudgetsByPartyId,
    regLedger,
    gameStateDoc,
    gameConfig,
    demographicDefaults,
  ] = await Promise.all([
    getUserData(),
    getRegionOfficials(stateId, countryId),
    getRegionGovernmentApproval(stateId, countryId),
    getRegionPlayers(stateId),
    getRegionNPPs(stateId, countryId),
    getRegionDemographics(stateId, countryId),
    getRegionPartyOrg(stateId, countryId),
    getRegionTurnout(stateId, countryId),
    getStateOverview(db, { countryId, stateId }),
    getStatePartyBudgets(db, countryId, stateId),
    getStateRegLedger(db, { countryId, stateId }),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { preset: 1, currentYear: 1, startingYear: 1 } }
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

  const activePreset = gameStateDoc?.preset ?? DEFAULT_SEED_PRESET;
  const priorityContext = priorityWorldContext(gameStateDoc);

  // The remaining reads below all depend only on data this batch already
  // returned, so they resolve together instead of as three separate round
  // trips: viewer party, office access and the region's active parties.
  const [
    regionalConditionsOverviewEnabled,
    currentParty,
    officeCanManage,
    regionParties,
    leanScale,
  ] = await Promise.all([
    // Pure config check — no round trip, kept in the batch for ordering.
    Promise.resolve(isRegionalConditionsOverviewEnabled(gameConfig)),
    // Viewer's party — used by the RegionDropdown to surface a "My Party" link
    // to this region's party-branch page when the viewer is in this country.
    getCurrentPartyNav(userData?.character),
    // Whether the viewer may reach the regional executive's Office page — the
    // human holder, OR an authorized party officer of an NPP-held office (state
    // Chair/Vice, or national Chair/Vice when the state party has neither).
    // Drives the "Office →" link visibility.
    userData?.character?._id
      ? resolveOfficeAccess(db, countryId, state._id, userData.character._id).then(
          (access) => access.canManage
        )
      : Promise.resolve(false),
    getElectorateProjectionParties(db, countryId),
    loadCountryLeanScale(db, countryId),
  ]);

  // Per-bucket electorate profile for the Demographics tab. Derived from the
  // same granular units the vote engine uses, so the tab cannot disagree with
  // the result. Null for a region with no Layer-1 substrate — the tab keeps its
  // archetype fallback there.
  const bucketProfile = await loadProfileLegislativePriorities(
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
  );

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
      ? await getVacantUSSenateClasses(db, stateId)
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
    ...o,
    _id: o._id.toString(),
    characterId: o.characterId?.toString() || null,
    nppId: o.nppId?.toString() || null,
    isNPP: o.isNPP ?? false,
  });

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
  const isSpecialEconomicZone = (await activeSpecialEconomicZone(db, countryId)) === stateId;

  return (
    <div className="min-h-screen bg-background">
      <main className="mx-auto max-w-7xl min-w-0 overflow-x-hidden px-4 sm:px-8 lg:px-12 py-8 sm:py-12 space-y-10">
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
          gdp={formatGDP(state.gdp, getCurrencyPrefix(countryId))}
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
            state={state}
            officials={serializedOfficials}
            players={serializedPlayers}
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
      </main>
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
