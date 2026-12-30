import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";
import type { CharacterDemographics } from "@/lib/db/types/character";
import type { NPP } from "@/lib/db/types/npp";
import type { ProfileBorderKey } from "@/lib/db/types/patreon";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { loadProfileCaucusAffiliation } from "@/lib/caucus/affiliations";
import { getDb } from "@/lib/mongodb";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { CDN_LOGO_URL } from "@/lib/images/staticCdnAssets";
import { getSiteUrl } from "@/lib/siteMetadata";
import { formatCount, formatMoney, formatPercent } from "@/lib/ui/numbers";
import { approvalTone, toneBg, toneBorder, toneForDelta, toneText } from "@/lib/ui/tone";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { getPartyHex, getPartyLabel } from "@/lib/utils/politics";
import { buildNppHref, parseNppId } from "@/lib/utils/profileUrls";
import { partyUrl, politiciansUrl, regionUrl, countryUrl } from "@/lib/urls";
import { NPP_MAX_DONOR_BASE_LEVEL } from "@/lib/npp/actionAi";
import { deriveCeoArchetype } from "@/lib/npp/ceoArchetype";
import {
  ceoLevel,
  ceoNextLevelGate,
  ceoOverheadDiscountPp,
  ceoProfitShareCap,
} from "@/lib/corporations/rules/nppCeoCareer";
import {
  DEFAULT_CEO_ALIGNMENT,
  ceoAlignmentEffects,
  type CeoCompensationTier,
} from "@/lib/corporations/rules/subsidiaryGovernance";
import { ceoCompetenceProfile } from "@/lib/corporations/rules/ceoCompetence";
import {
  buildCareerHeadline,
  decayedMemoryWeight,
  deriveTopTies,
} from "@/lib/nppAutonomy/v7/rules/politicalMemory";
import { CaucusAffiliationBadge } from "@/components/party/CaucusAffiliationBadge";
import { InfoTooltip } from "@/components/InfoTooltip";
import { ShareGamePage } from "@/components/ShareGamePage";
import { Tooltip } from "@/components/ui/Tooltip";
import { PublicFinancialDisclosuresPanel } from "@/components/profile/PublicFinancialDisclosuresPanel";
import { PolicyDemographicsCard } from "@/app/profile/components/PolicyDemographicsCard";
import { ProfilePictureLightbox } from "@/app/profile/components/ProfilePictureLightbox";
import { SectionHeader } from "@/app/profile/components/ProfileMeters";
import {
  PROFILE_ASIDE_COLUMN_CLASS,
  PROFILE_CONTAINER_CLASS,
  PROFILE_GRID_CLASS,
  PROFILE_LINK_CLASS,
  PROFILE_MAIN_COLUMN_CLASS,
} from "@/app/profile/components/profileStyles";
import { COMPASS_PARTY_MARKER, COMPASS_STATE_MARKER } from "@/app/profile/components/compassColors";
import type { CompassMarker } from "@/components/PoliticalCompass";
import { NppExecutiveSection, type ExecutiveTrackRow } from "./NppExecutiveSection";
import { NppForecastCard } from "./NppForecastCard";
import { NppInteractCard } from "./NppInteractCard";
import { getNPPData } from "./nppProfileData";
import {
  buildNppSummary,
  describePersonalityLevel,
  formatStatusLabel,
  formatTurnTiming,
} from "./nppProfileUtils";

interface PageProps {
  params: Promise<{ id: string }>;
}

const LEGISLATIVE_OFFICE_TYPES = new Set([
  "house",
  "senate",
  "stateSenate",
  "commons",
  "regionalCouncil",
  "shugiin",
  "sangiin",
  "bundestag",
  "landtag",
  "dail",
  "seanad",
  "localCouncil",
  "npcDelegate",
  "peoplesCongress",
  "volkskammerDeputy",
  "landAssembly",
  "supremeSovietDeputy",
  "nationalitiesDeputy",
  "republicSupremeSoviet",
  "unionCongressDeputy",
]);

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const parsed = parseNppId(id);
  if (!parsed) return {};

  const db = await getDb();
  const projection = {
    name: 1,
    party: 1,
    homeState: 1,
    countryId: 1,
    avatarUrl: 1,
    currentOffice: 1,
  } as const;

  let npp: NPP | null = null;
  if (parsed.type === "sequential") {
    npp = await nppsCollection(db).findOne({ sequentialId: parsed.value }, { projection });
  } else if (ObjectId.isValid(parsed.value)) {
    npp = await nppsCollection(db).findOne({ _id: new ObjectId(parsed.value) }, { projection });
  }
  if (!npp) return {};

  const countryId = (npp.countryId ?? "US") as CountryId;
  const officeLabel = getOfficeLabel(npp.currentOffice, countryId);
  const title = `${npp.name} | A House Divided`;
  const description = `${officeLabel} · ${getPartyLabel(npp.party)} · ${displayCanadianRegionCode(npp.homeState)}, ${countryId}. Non-player politician.`;
  const url = `${getSiteUrl()}/politicians/npp/${id}`;
  const image = npp.avatarUrl || CDN_LOGO_URL;

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      type: "profile",
      url,
      images: [{ url: image, width: 512, height: 512, alt: npp.name }],
    },
    twitter: { card: "summary", title, description, images: [image] },
  };
}

function NeutralMeter({ value }: { value: number }) {
  const pct = Math.min(100, Math.max(0, value));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-track">
      <div className="h-full rounded-full bg-foreground/70" style={{ width: `${pct}%` }} />
    </div>
  );
}

export default async function NppProfilePage({ params }: PageProps) {
  const { id } = await params;
  const [data, viewer] = await Promise.all([getNPPData(id), getAuthUserWithCharacter()]);

  if (!data) notFound();

  const viewerHasCharacter = !!viewer && viewer.hasCharacter && !!viewer.character;
  const {
    npp,
    homeState,
    party,
    ledCorporation,
    disclosures,
    currentTurn,
    currentYear,
    dateCtx,
    activeRaces,
    activeEndorsements,
    memoryActors,
    db,
  } = data;

  const nppCountry = (npp.countryId ?? "US") as CountryId;
  const countryCfg = getCountryClientConfig(nppCountry);
  const currentOfficeCfg = npp.currentOffice
    ? countryCfg?.officeTypes.find((o) => o.key === npp.currentOffice?.type)
    : undefined;
  const affiliation = party
    ? await loadProfileCaucusAffiliation(
        db,
        !!viewer,
        { _id: npp._id, countryId: party.countryId, party: npp.party, factionId: npp.factionId },
        true,
        "npp"
      )
    : null;

  const partyHex = getPartyHex(npp.party, party?.color ?? undefined);
  const partyName =
    party?.name ?? (npp.party === "independent" ? "Independent" : getPartyLabel(npp.party));
  const stateName = displayCanadianRegionCode(homeState?.name ?? npp.homeState);
  const officeLabel = getOfficeLabel(npp.currentOffice, nppCountry);
  const roleHeadline = npp.isTechnocrat && npp.technocratRole ? npp.technocratRole : officeLabel;
  const hasLegislativeOffice =
    !npp.isTechnocrat &&
    npp.currentOffice != null &&
    (LEGISLATIVE_OFFICE_TYPES.has(npp.currentOffice.type) ||
      (currentOfficeCfg != null &&
        !currentOfficeCfg.isExecutive &&
        npp.currentOffice.type !== "centralBankChair"));

  const favorability = npp.favorability ?? 50;
  const influence = npp.politicalInfluence ?? 0;
  const funds = npp.funds ?? 0;
  const nppCurrencySymbol = getCurrencyPrefix(
    nppCountry,
    undefined,
    await getGameStatePresetOrDefault(db)
  );
  const donorBaseLevel = npp.donorBaseLevel ?? 0;
  const actionPoints = npp.actionPoints ?? 0;

  const loyalty = npp.personality?.loyalty ?? 0;
  const ambition = npp.personality?.ambition ?? 0;
  const stubbornness = npp.personality?.stubbornness ?? 0;

  const summary = buildNppSummary({
    npp,
    partyName,
    stateName,
    officeLabel,
    currentTurn,
    ledCorporationName: ledCorporation?.name ?? null,
    activeRaceLabel: activeRaces[0]
      ? `${activeRaces[0].regionLabel} ${activeRaces[0].label}`
      : null,
  });

  const favNote =
    favorability >= 60 ? "Popular" : favorability >= 40 ? "Mixed standing" : "Unpopular";

  const ceoArchetype = npp.personality ? deriveCeoArchetype(npp.personality) : null;
  const ceoStyleLabel = ceoArchetype
    ? {
        aggressive: "Aggressive",
        cautious: "Cautious",
        innovator: "Innovator",
        costCutter: "Cost-cutter",
      }[ceoArchetype]
    : null;

  const trackRows: ExecutiveTrackRow[] = Object.entries(npp.ceoTrackRecord ?? {})
    .filter(([, rec]) => rec && (rec.turns ?? 0) > 0)
    .map(([lane, rec]) => ({
      lane,
      laneLabel: lane.replaceAll("_", " "),
      level: ceoLevel(rec),
      turns: rec.turns ?? 0,
      relMarginPp: Math.round((rec.relMarginPp ?? 0) * 10) / 10,
      kpisMet: rec.kpisMet ?? 0,
      kpisMissed: rec.kpisMissed ?? 0,
      isActive: ledCorporation?.lane === lane,
    }))
    .sort((a, b) => b.level - a.level || b.turns - a.turns || a.lane.localeCompare(b.lane));

  const primaryCeoLevel = ledCorporation?.ceoLevel ?? trackRows[0]?.level ?? 1;
  const activeTier: CeoCompensationTier = ledCorporation?.compensationTier ?? "market";
  const activeAlignment = ledCorporation?.alignment ?? DEFAULT_CEO_ALIGNMENT;
  const activeComp = ceoCompetenceProfile(primaryCeoLevel, activeAlignment, activeTier);
  const activeAlignEffects = ceoAlignmentEffects(activeAlignment, activeTier);
  const activeOverheadDiscountPp =
    ledCorporation != null
      ? Math.round(
          ceoOverheadDiscountPp(primaryCeoLevel, ledCorporation.managementOverheadPp ?? 0) * 100
        ) / 100
      : 0;
  const nextGate = ceoNextLevelGate(primaryCeoLevel);
  const profitShareCapPct = Math.round(ceoProfitShareCap(primaryCeoLevel) * 100);
  const showExecutiveCard = ledCorporation != null || trackRows.length > 0;

  const nextGateSummary =
    nextGate == null
      ? "Maximum executive tier reached."
      : nextGate.minTurns != null && nextGate.minRelMarginPp != null
        ? `Next tier (Tier ${formatCount(nextGate.nextLevel)}) requires ${formatCount(nextGate.minTurns)} turns, +${nextGate.minRelMarginPp} pp vs peers${nextGate.minKpisMet ? `, and ${formatCount(nextGate.minKpisMet)}+ met mandate goals` : ""}.`
        : `Advances toward Tier ${formatCount(nextGate.nextLevel)} with tenure, margin vs peers, and met mandate goals.`;

  const tenureTiming =
    ledCorporation?.tenureStartTurn != null
      ? (() => {
          const t = formatTurnTiming(ledCorporation.tenureStartTurn, dateCtx);
          return [`Since ${t.turnLabel}`, t.relative, t.gameMonth].filter(Boolean).join(" · ");
        })()
      : null;

  const careerHeadline = buildCareerHeadline(npp, currentTurn);
  const memoryEvents = (npp.politicalMemory ?? [])
    .map((event) => ({ event, weight: decayedMemoryWeight(event, currentTurn) }))
    .filter((entry) => entry.weight !== 0)
    .slice(0, 6);
  const memoryTies = deriveTopTies(npp.politicalMemory, currentTurn, 3);

  const compassMarkers: CompassMarker[] = [];
  if (party) {
    compassMarkers.push({
      economic: party.economicPosition,
      social: party.socialPosition,
      label: "Party",
      kind: "party",
      color: COMPASS_PARTY_MARKER,
    });
  }
  if (
    typeof homeState?.cachedEconomicLean === "number" &&
    typeof homeState?.cachedSocialLean === "number"
  ) {
    compassMarkers.push({
      economic: homeState.cachedEconomicLean,
      social: homeState.cachedSocialLean,
      label: "State",
      kind: "state",
      color: COMPASS_STATE_MARKER,
    });
  }

  const nppDemographics: Partial<CharacterDemographics> | null =
    npp.gender || npp.ethnicity
      ? {
          gender: npp.gender,
          race: npp.ethnicity,
        }
      : null;

  const nppAge =
    typeof npp.birthYear === "number" &&
    typeof currentYear === "number" &&
    Number.isFinite(npp.birthYear) &&
    Number.isFinite(currentYear)
      ? Math.max(18, currentYear - npp.birthYear)
      : null;

  const executiveTermsMap = npp.executiveTermsServed ?? {};
  const executiveTermsInCountry = executiveTermsMap[nppCountry] ?? 0;

  return (
    <div className="min-h-screen overflow-x-hidden bg-background pb-16">
      {/* Header band matching player profile layout */}
      <div className="border-b border-card-border bg-card">
        <div className={`${PROFILE_CONTAINER_CLASS} pt-6 pb-6 sm:pt-8`}>
          <nav className="mb-5 flex flex-wrap items-center gap-2 text-body-sm text-muted">
            <Link
              href={politiciansUrl(nppCountry)}
              className="transition-colors hover:text-foreground"
            >
              Politicians
            </Link>
            <span aria-hidden>/</span>
            <span className="min-w-0 break-words text-foreground">{npp.name}</span>
            <div className="ml-auto">
              <ShareGamePage href={buildNppHref(npp)} />
            </div>
          </nav>

          {affiliation && party && (
            <div className="mb-3">
              <CaucusAffiliationBadge
                affiliation={affiliation}
                countryId={party.countryId}
                partyId={String(party.sequentialId)}
                canViewCaucus
              />
            </div>
          )}

          <header className="space-y-5">
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-4 sm:gap-x-6 sm:gap-y-3">
              <div className="sm:row-span-2">
                <ProfilePictureLightbox
                  avatarUrl={npp.avatarUrl}
                  characterName={npp.name}
                  borderKey={(npp.borderKey as ProfileBorderKey | null | undefined) ?? null}
                  tintColor={npp.tintColor}
                  size="header"
                />
              </div>

              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="break-words font-sans text-display font-bold leading-tight tracking-tight text-foreground">
                      {npp.name}
                    </h1>
                    <span className="inline-flex items-center gap-1 rounded-full border border-card-border bg-card-elevated px-2.5 py-0.5 text-body-sm font-semibold tracking-wider text-muted">
                      NPP
                      <Tooltip
                        label="About non-player politicians"
                        content="Non-player politician: acts autonomously in elections, legislatures, and companies."
                      />
                    </span>
                    {npp.retiredAt && (
                      <span className="inline-flex items-center rounded-full border border-card-border bg-card-elevated px-2.5 py-0.5 text-body-sm font-medium text-muted">
                        Retired
                      </span>
                    )}
                    {npp.isTechnocrat && (
                      <span className="inline-flex items-center rounded-full border border-card-border bg-card-elevated px-2.5 py-0.5 text-body-sm font-medium text-muted">
                        Technocrat
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-heading font-medium text-foreground">{roleHeadline}</p>
                </div>
              </div>

              <div className="col-span-2 space-y-4 sm:col-span-1 sm:col-start-2">
                <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-body text-muted">
                  {npp.party === "independent" ? (
                    <span className="font-medium text-foreground">Independent</span>
                  ) : party ? (
                    <Link
                      href={partyUrl(party.countryId, party.sequentialId)}
                      title={party.name}
                      className="inline-flex items-center gap-1.5 font-medium text-foreground underline-offset-4 hover:underline"
                    >
                      <span
                        aria-hidden
                        className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                        style={{ backgroundColor: partyHex }}
                      />
                      {party.name}
                    </Link>
                  ) : (
                    <span className="font-medium text-foreground">{partyName}</span>
                  )}

                  <span>
                    <Link
                      href={regionUrl(nppCountry, npp.homeState)}
                      title={stateName}
                      className="underline-offset-4 hover:text-foreground hover:underline"
                    >
                      {stateName}
                    </Link>
                    {", "}
                    <Link
                      href={countryCfg?.overviewPath ?? countryUrl(nppCountry)}
                      title={countryCfg?.name ?? nppCountry}
                      className="underline-offset-4 hover:text-foreground hover:underline"
                    >
                      {countryCfg?.name ?? nppCountry}
                    </Link>
                  </span>

                  {nppAge != null && (
                    <span className="tabular-nums">
                      Age {formatCount(nppAge)} (born {npp.birthYear})
                    </span>
                  )}
                </p>

                <p className="max-w-[65ch] text-body-lg leading-relaxed text-foreground/90">
                  {summary}
                </p>
              </div>
            </div>
          </header>
        </div>
      </div>

      {/* Main two-column body */}
      <div className={`${PROFILE_CONTAINER_CLASS} pt-8`}>
        <div className={PROFILE_GRID_CLASS}>
          {/* Main column (2/3) */}
          <div className={PROFILE_MAIN_COLUMN_CLASS}>
            {/* Political standing & resources */}
            <section>
              <SectionHeader>Political standing</SectionHeader>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="whitespace-nowrap border-b border-card-border text-body-sm text-muted">
                      <th scope="col" className="pb-2 pr-3 text-left font-medium">
                        Measure
                      </th>
                      <th scope="col" className="px-3 pb-2 text-right font-medium">
                        Value
                      </th>
                      <th
                        scope="col"
                        className="hidden w-1/2 pb-2 pl-6 text-left font-medium md:table-cell"
                      >
                        Notes
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-card-border/60">
                      <th scope="row" className="py-3 pr-3 text-left align-baseline">
                        <InfoTooltip
                          trigger={
                            <span className="text-body font-medium text-foreground underline decoration-dotted decoration-muted/60 underline-offset-4">
                              Favorability
                            </span>
                          }
                        >
                          <p className="text-muted">
                            Public approval of this politician. Affects voter support in elections
                            and party standing.
                          </p>
                        </InfoTooltip>
                      </th>
                      <td
                        className={`whitespace-nowrap px-3 py-3 text-right align-baseline text-heading font-semibold tabular-nums ${toneText(approvalTone(favorability))}`}
                      >
                        {formatPercent(favorability, 1)}
                      </td>
                      <td className="hidden py-3 pl-6 align-baseline text-body-sm text-muted md:table-cell">
                        {favNote}
                      </td>
                    </tr>

                    <tr
                      className={
                        !npp.isTechnocrat && !npp.retiredAt
                          ? "border-b border-card-border/60"
                          : undefined
                      }
                    >
                      <th scope="row" className="py-3 pr-3 text-left align-baseline">
                        <InfoTooltip
                          trigger={
                            <span className="text-body font-medium text-foreground underline decoration-dotted decoration-muted/60 underline-offset-4">
                              Political influence
                            </span>
                          }
                        >
                          <p className="text-muted">
                            Local political clout in {stateName}. Boosts election prospects and
                            endorsement weight.
                          </p>
                        </InfoTooltip>
                      </th>
                      <td className="whitespace-nowrap px-3 py-3 text-right align-baseline text-heading font-semibold tabular-nums text-foreground">
                        {formatPercent(influence, 1)}
                      </td>
                      <td className="hidden py-3 pl-6 align-baseline text-body-sm text-muted md:table-cell">
                        Reach in {stateName}
                      </td>
                    </tr>

                    {!npp.isTechnocrat && !npp.retiredAt && (
                      <tr>
                        <th scope="row" className="py-3 pr-3 text-left align-baseline">
                          <InfoTooltip
                            trigger={
                              <span className="text-body font-medium text-foreground underline decoration-dotted decoration-muted/60 underline-offset-4">
                                Action capacity
                              </span>
                            }
                          >
                            <p className="text-muted">
                              Action points saved for campaigning, fundraising, and party activity.
                            </p>
                          </InfoTooltip>
                        </th>
                        <td className="whitespace-nowrap px-3 py-3 text-right align-baseline text-heading font-semibold tabular-nums text-foreground">
                          {formatCount(actionPoints)}
                          <span className="ml-1 text-body font-normal text-muted">/ 100</span>
                        </td>
                        <td className="hidden py-3 pl-6 align-baseline text-body-sm text-muted md:table-cell">
                          Available for autonomous moves
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Finances & public disclosures (kept separate from political standing) */}
            <section>
              <SectionHeader>Finances</SectionHeader>
              <p className="-mt-2 mb-4 text-body-sm text-muted">
                Campaign war chest and disclosed corporate equity.
              </p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6">
                <div className="flex flex-col items-start gap-0.5 py-1">
                  <InfoTooltip
                    trigger={<span className="text-body-sm text-muted">Campaign funds</span>}
                  >
                    <p className="text-muted">
                      War chest available for campaigns, local spending, and political actions. Held
                      in home currency.
                    </p>
                  </InfoTooltip>
                  <span
                    className="text-heading font-semibold tabular-nums text-foreground"
                    title={formatMoney(funds, { symbol: nppCurrencySymbol })}
                  >
                    {formatMoney(funds, { compact: true, symbol: nppCurrencySymbol })}
                  </span>
                </div>

                <div className="flex flex-col items-start gap-0.5 py-1">
                  <InfoTooltip
                    trigger={<span className="text-body-sm text-muted">Donor network</span>}
                  >
                    <p className="text-muted">
                      Fundraising tier (0 to {formatCount(NPP_MAX_DONOR_BASE_LEVEL)}). Higher levels
                      generate more campaign cash and increase donor weight on legislative votes.
                    </p>
                  </InfoTooltip>
                  <span className="text-heading font-semibold tabular-nums text-foreground">
                    Level {formatCount(donorBaseLevel)}
                    <span className="ml-1 text-body font-normal text-muted">
                      / {formatCount(NPP_MAX_DONOR_BASE_LEVEL)} max
                    </span>
                  </span>
                </div>
              </div>
              <PublicFinancialDisclosuresPanel disclosures={disclosures} />
            </section>

            {/* Legislative voting record (active outlook + past bills) */}
            <NppForecastCard
              nppId={npp._id}
              countryId={nppCountry}
              dateCtx={dateCtx}
              hasLegislativeOffice={hasLegislativeOffice}
            />

            {/* Temperament & traits */}
            <section>
              <SectionHeader>Temperament</SectionHeader>
              <div className="divide-y divide-card-border/60 rounded-xl border border-card-border bg-card">
                {[
                  {
                    label: "Party loyalty",
                    value: loyalty,
                    description: "How reliably they follow party leadership and whip directives.",
                  },
                  {
                    label: "Ambition",
                    value: ambition,
                    description:
                      "How aggressively they pursue higher office, nominations, and corporate posts.",
                  },
                  {
                    label: "Stubbornness",
                    value: stubbornness,
                    description:
                      "How firmly they resist outside pressure, whips, and deals that conflict with their views.",
                  },
                ].map((trait) => (
                  <div key={trait.label} className="space-y-2 p-4 sm:px-5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-body font-medium text-foreground">{trait.label}</span>
                      <span className="text-body-sm tabular-nums text-muted">
                        <strong className="font-semibold text-foreground">
                          {describePersonalityLevel(trait.value)}
                        </strong>{" "}
                        ({formatCount(trait.value)} / 100)
                      </span>
                    </div>
                    <NeutralMeter value={trait.value} />
                    <p className="text-body-sm text-muted">{trait.description}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* Executive career (shown when leading a corp or holding a track record) */}
            {showExecutiveCard && (
              <NppExecutiveSection
                ceoStyleLabel={ceoStyleLabel}
                primaryCeoLevel={primaryCeoLevel}
                profitShareCapPct={profitShareCapPct}
                nextGateSummary={nextGateSummary}
                overheadDiscountDisplay={
                  activeOverheadDiscountPp > 0
                    ? `-${activeOverheadDiscountPp} pp`
                    : `Up to -${formatCount(Math.min(100, (primaryCeoLevel - 1) * 10))}%`
                }
                pricingSpeedPct={Math.round(activeComp.pricingStepScale * 100)}
                logisticsLabel={
                  activeComp.logisticsHeadroomTarget > 0 ? "+1 slot ahead" : "Standard"
                }
                cadenceLabel={
                  activeComp.strategyCadenceDelta < 0
                    ? `${formatCount(Math.abs(activeComp.strategyCadenceDelta))}t faster`
                    : activeComp.strategyCadenceDelta > 0
                      ? `+${formatCount(activeComp.strategyCadenceDelta)}t slower`
                      : "Standard"
                }
                ledCorporation={
                  ledCorporation
                    ? {
                        name: ledCorporation.name,
                        sequentialId: ledCorporation.sequentialId,
                        tenureStartTurn: ledCorporation.tenureStartTurn,
                        tenureTiming,
                        ceoSalaryDisplay:
                          ledCorporation.ceoSalary != null
                            ? `${formatMoney(ledCorporation.ceoSalary, { symbol: nppCurrencySymbol })}/day`
                            : "Unset",
                        alignment: activeAlignment,
                        alignmentBand: activeAlignEffects.band,
                        compensationTier: activeTier,
                        governanceGrade: ledCorporation.governanceGrade ?? "C",
                      }
                    : null
                }
                trackRows={trackRows}
              />
            )}

            {/* Political record & ties */}
            <section>
              <SectionHeader>Political record</SectionHeader>
              <p className="mb-4 text-body-sm text-muted">{careerHeadline}</p>

              {memoryEvents.length > 0 ? (
                <ul className="divide-y divide-card-border/60 rounded-xl border border-card-border bg-card">
                  {memoryEvents.map(({ event, weight }, idx) => {
                    const timing = formatTurnTiming(event.turn, dateCtx);
                    const tone = toneForDelta(weight);
                    const badgeLabel = weight > 0 ? "Positive" : "Grievance";
                    return (
                      <li
                        key={`${event.kind}-${event.actorId}-${event.turn}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-body-sm sm:px-5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-foreground">{event.summary}</p>
                          <p className="mt-0.5 text-body-sm text-muted">
                            {[timing.turnLabel, timing.relative, timing.gameMonth]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        </div>
                        <span
                          className={`shrink-0 rounded-full border px-2.5 py-0.5 text-body-sm font-medium ${toneBorder(tone)} ${toneBg(tone)} ${toneText(tone)}`}
                        >
                          {badgeLabel}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-body-sm text-muted">
                  No recent political favors or grievances on record.
                </p>
              )}

              {(memoryTies.allies.length > 0 || memoryTies.rivals.length > 0) && (
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-card-border bg-card p-4">
                    <p
                      className={`mb-2 text-body-sm font-semibold uppercase tracking-wider ${toneText("gain")}`}
                    >
                      Trusted allies
                    </p>
                    {memoryTies.allies.length > 0 ? (
                      <ul className="space-y-2 text-body-sm text-foreground">
                        {memoryTies.allies.map((ally) => {
                          const actor = memoryActors[`${ally.actorKind}:${ally.actorId}`];
                          return (
                            <li key={`${ally.actorKind}:${ally.actorId}`}>
                              {actor && (
                                <Link href={actor.href} className={`mr-1.5 ${PROFILE_LINK_CLASS}`}>
                                  {actor.name}
                                </Link>
                              )}
                              <span className="text-muted">{ally.latestSummary}</span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="text-body-sm text-muted">None yet</p>
                    )}
                  </div>

                  <div className="rounded-xl border border-card-border bg-card p-4">
                    <p
                      className={`mb-2 text-body-sm font-semibold uppercase tracking-wider ${toneText("loss")}`}
                    >
                      Active grievances
                    </p>
                    {memoryTies.rivals.length > 0 ? (
                      <ul className="space-y-2 text-body-sm text-foreground">
                        {memoryTies.rivals.map((rival) => {
                          const actor = memoryActors[`${rival.actorKind}:${rival.actorId}`];
                          return (
                            <li key={`${rival.actorKind}:${rival.actorId}`}>
                              {actor && (
                                <Link href={actor.href} className={`mr-1.5 ${PROFILE_LINK_CLASS}`}>
                                  {actor.name}
                                </Link>
                              )}
                              <span className="text-muted">{rival.latestSummary}</span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="text-body-sm text-muted">None</p>
                    )}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Aside column (1/3) */}
          <div className={PROFILE_ASIDE_COLUMN_CLASS}>
            {viewerHasCharacter && !npp.retiredAt && (
              <NppInteractCard nppId={npp._id.toString()} nppName={npp.name} />
            )}

            <PolicyDemographicsCard
              economic={npp.policies?.economic ?? 0}
              social={npp.policies?.social ?? 0}
              markers={compassMarkers.length > 0 ? compassMarkers : undefined}
              demographics={nppDemographics}
              currentCountryId={nppCountry}
              subjectLabel={npp.name}
            />

            {activeRaces.length > 0 && (
              <section>
                <SectionHeader level="aside">Current elections</SectionHeader>
                <ul className="divide-y divide-card-border/60">
                  {activeRaces.map((race) => (
                    <li key={race.electionId} className="py-2">
                      <Link
                        href={`/elections/${race.electionId}`}
                        className={`text-body-sm ${PROFILE_LINK_CLASS}`}
                      >
                        {race.label}
                      </Link>
                      <p className="mt-0.5 text-body-sm text-muted">
                        {race.regionLabel} · Cycle {race.cycle} · {formatStatusLabel(race.status)}
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {activeEndorsements.length > 0 && (
              <section>
                <SectionHeader level="aside">Active endorsements</SectionHeader>
                <ul className="divide-y divide-card-border/60">
                  {activeEndorsements.map((endorsement) => (
                    <li key={endorsement.id} className="py-2 text-body-sm">
                      <Link href={endorsement.candidateHref} className={PROFILE_LINK_CLASS}>
                        {endorsement.candidateName}
                      </Link>
                      <p className="mt-0.5 text-body-sm text-muted">
                        <Link
                          href={`/elections/${endorsement.electionId}`}
                          className="underline-offset-4 hover:text-foreground hover:underline"
                        >
                          {endorsement.electionLabel}
                        </Link>
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {executiveTermsInCountry > 0 && (
              <section>
                <SectionHeader level="aside">Service record</SectionHeader>
                <dl className="divide-y divide-card-border/60 text-body-sm">
                  <div className="flex items-baseline justify-between gap-4 py-2">
                    <dt className="text-muted">Executive terms served</dt>
                    <dd className="font-medium tabular-nums text-foreground">
                      {formatCount(executiveTermsInCountry)}
                    </dd>
                  </div>
                </dl>
              </section>
            )}
          </div>
        </div>
      </div>

      <div className={`${PROFILE_CONTAINER_CLASS} pt-12`}>
        <Link
          href={politiciansUrl(nppCountry)}
          className="text-body-sm text-muted transition-colors hover:text-foreground"
        >
          ← Back to politicians
        </Link>
      </div>
    </div>
  );
}
