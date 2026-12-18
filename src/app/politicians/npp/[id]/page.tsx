import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";
import { CDN_LOGO_URL } from "@/lib/images/staticCdnAssets";
import type { Metadata } from "next";
import Image from "next/image";
import { notFound, redirect } from "next/navigation";
import { ObjectId } from "mongodb";
import Link from "next/link";
import { getDb } from "@/lib/mongodb";
import { parseNppId } from "@/lib/utils/profileUrls";
import { formatMoney } from "@/lib/ui/numbers";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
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
  effectiveSubsidiaryGovernanceGrade,
  type CeoCompensationTier,
} from "@/lib/corporations/rules/subsidiaryGovernance";
import { ceoCompetenceProfile } from "@/lib/corporations/rules/ceoCompetence";
import { corporationLane } from "@/lib/corporations/caretakerCeo";
import { getPartyColor, getPartyHex, ensureReadableOnDark } from "@/lib/utils/politics";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { CaucusAffiliationBadge } from "@/components/party/CaucusAffiliationBadge";
import { loadProfileCaucusAffiliation } from "@/lib/caucus/affiliations";
import { PolicyDisplay } from "@/components/PolicyDisplay";
import { regionUrl, partyUrl } from "@/lib/urls";
import { getSiteUrl } from "@/lib/siteMetadata";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { NppForecastCard } from "./NppForecastCard";
import { NppCapitalPanel } from "./NppCapitalPanel";
import { NppDealsPanel } from "./NppDealsPanel";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { NPP_MAX_DONOR_BASE_LEVEL } from "@/lib/npp/actionAi";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import {
  buildCareerHeadline,
  decayedMemoryWeight,
  deriveTopTies,
} from "@/lib/nppAutonomy/v7/rules/politicalMemory";
import { loadPublicFinancialDisclosures } from "@/lib/character/financialDisclosures";
import { PublicFinancialDisclosuresPanel } from "@/components/profile/PublicFinancialDisclosuresPanel";
import { toneForDelta, toneText } from "@/lib/ui/tone";

interface PageProps {
  params: Promise<{ id: string }>;
}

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

  const officeLabel = getOfficeLabel(npp.currentOffice);
  const title = `${npp.name} | A House Divided`;
  const description = `${officeLabel} · ${npp.party} · ${npp.homeState}${npp.countryId ? `, ${npp.countryId}` : ""}. Non-player politician.`;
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

function StatMeter({
  value,
  max = 100,
  fillClass,
}: {
  value: number;
  max?: number;
  fillClass: string;
}) {
  const pct = Math.min(100, Math.max(0, (value / max) * 100));
  return (
    <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
      <div
        className={`h-full rounded-full ${fillClass} transition-all duration-500`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

async function getNPPData(id: string) {
  const parsed = parseNppId(id);
  if (!parsed) return null;

  const db = await getDb();

  let npp: NPP | null = null;

  if (parsed.type === "sequential") {
    npp = await nppsCollection(db).findOne({ sequentialId: parsed.value });
  } else {
    if (!ObjectId.isValid(parsed.value)) return null;
    npp = await nppsCollection(db).findOne({ _id: new ObjectId(parsed.value) });

    if (npp?.sequentialId) {
      redirect(`/politicians/npp/${npp.sequentialId}`);
    }
  }

  if (!npp) return null;

  const homeState = await statesCollection(db).findOne({
    _id: npp.homeState,
    countryId: npp.countryId,
  });
  let party: PoliticalParty | null = null;
  if (npp.party && npp.party !== "independent") {
    const partySeqId = parseInt(npp.party, 10);
    const nppCountry = npp.countryId ?? "US";
    if (!isNaN(partySeqId)) {
      party = await politicalPartiesCollection(db).findOne({
        sequentialId: partySeqId,
        countryId: nppCountry,
      });
    }
  }

  // Corporation this NPP currently runs as CEO, if any (parity with politician
  // profiles that surface office). ceoId holds the NPP _id when ceoType === "npp".
  const ledCorp = await corporationsCollection(db).findOne(
    { ceoType: "npp", ceoId: npp._id, ceoVacant: { $ne: true } },
    {
      projection: {
        name: 1,
        sequentialId: 1,
        type: 1,
        ceoHistory: 1,
        ceoPay: 1,
        ceoSalary: 1,
        operatorPolicy: 1,
        governanceRating: 1,
        managementOverheadPp: 1,
        boardOfDirectors: 1,
        boardReputation: 1,
        boardScandals: 1,
      },
    }
  );
  let ledCorporation: {
    name: string;
    sequentialId?: number;
    type?: string;
    lane?: string;
    tenureStartTurn?: number;
    ceoSalary?: number;
    ceoLevel?: number;
    alignment?: number;
    compensationTier?: CeoCompensationTier;
    governanceGrade?: string;
    managementOverheadPp?: number;
  } | null = null;
  if (ledCorp) {
    const openTenure = (ledCorp.ceoHistory ?? []).find(
      (t) =>
        t.ceoType === "npp" && t.holderId?.toString() === npp._id.toString() && t.endTurn == null
    );
    const lane = corporationLane(ledCorp);
    const laneRec = lane ? npp.ceoTrackRecord?.[lane] : undefined;
    const boardSeats = ledCorp.boardOfDirectors ?? [];
    ledCorporation = {
      name: ledCorp.name,
      sequentialId: ledCorp.sequentialId,
      type: ledCorp.type,
      lane: lane ?? undefined,
      tenureStartTurn: openTenure?.startTurn,
      ceoSalary: ledCorp.ceoSalary,
      ceoLevel: ledCorp.ceoPay?.level ?? ceoLevel(laneRec),
      alignment: ledCorp.ceoPay?.alignment ?? DEFAULT_CEO_ALIGNMENT,
      compensationTier: ledCorp.operatorPolicy?.compensationTier ?? "market",
      governanceGrade: effectiveSubsidiaryGovernanceGrade({
        storedRating: ledCorp.governanceRating,
        boardSeatsFilled: boardSeats.filter((s) => s.directorCharacterId != null).length,
        boardSeatTotal: boardSeats.length,
        boardReputation: ledCorp.boardReputation,
        boardScandals: ledCorp.boardScandals,
        kpisMet: laneRec?.kpisMet,
        kpisMissed: laneRec?.kpisMissed,
      }),
      managementOverheadPp: ledCorp.managementOverheadPp ?? 0,
    };
  }

  const disclosures = await loadPublicFinancialDisclosures(db, {
    subjectKind: "npp",
    subjectId: npp._id,
    countryId: npp.countryId ?? "US",
  });

  return {
    npp,
    homeState,
    party,
    ledCorporation,
    disclosures,
    currentTurn: disclosures.currentTurn ?? 0,
    db,
  };
}

export default async function NppProfilePage({ params }: PageProps) {
  const { id } = await params;
  const [data, viewer] = await Promise.all([getNPPData(id), getAuthUserWithCharacter()]);

  if (!data) notFound();

  const viewerHasCharacter = !!viewer && viewer.hasCharacter && !!viewer.character;

  const { npp, homeState, party, ledCorporation, disclosures, currentTurn, db } = data;
  const careerHeadline = buildCareerHeadline(npp, currentTurn);
  const memoryEvents = (npp.politicalMemory ?? [])
    .map((event) => ({ event, weight: decayedMemoryWeight(event, currentTurn) }))
    .filter((entry) => entry.weight !== 0)
    .slice(0, 6);
  const memoryTies = deriveTopTies(npp.politicalMemory, currentTurn, 3);
  const affiliation = party
    ? await loadProfileCaucusAffiliation(
        db,
        !!viewer,
        { _id: npp._id, countryId: party.countryId, party: npp.party, factionId: npp.factionId },
        true,
        "npp"
      )
    : null;
  const ceoArchetype = npp.personality ? deriveCeoArchetype(npp.personality) : null;
  const ceoStyleLabel = ceoArchetype
    ? {
        aggressive: "Aggressive",
        cautious: "Cautious",
        innovator: "Innovator",
        costCutter: "Cost-cutter",
      }[ceoArchetype]
    : null;
  const partyColor = party?.color ?? null;
  const partyHex = getPartyHex(npp.party, partyColor ?? undefined);
  const partyName = party?.name ?? (npp.party === "independent" ? "Independent" : npp.party);
  const stateName = homeState?.name ?? npp.homeState;
  const officeLabel = getOfficeLabel(npp.currentOffice);
  const favorability = npp.favorability ?? 50;
  const influence = npp.politicalInfluence ?? 0;

  // Campaign funds are denominated in the NPP's home currency.
  const funds = npp.funds ?? 0;
  const nppCurrencySymbol = getCurrencyPrefix(npp.countryId ?? "US");
  const donorBaseLevel = npp.donorBaseLevel ?? 0;
  const actionPoints = npp.actionPoints ?? 0;

  const loyalty = npp.personality?.loyalty ?? 0;
  const ambition = npp.personality?.ambition ?? 0;
  const stubbornness = npp.personality?.stubbornness ?? 0;

  const trackRows = Object.entries(npp.ceoTrackRecord ?? {})
    .filter(([, rec]) => rec && (rec.turns ?? 0) > 0)
    .map(([lane, rec]) => ({
      lane,
      level: ceoLevel(rec),
      turns: rec.turns ?? 0,
      relMarginPp: Math.round((rec.relMarginPp ?? 0) * 10) / 10,
      kpisMet: rec.kpisMet ?? 0,
      kpisMissed: rec.kpisMissed ?? 0,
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

  const bio = npp.retiredAt
    ? `${npp.name} is a retired Non-Player Politician (NPP) who previously ${officeLabel === "Private Citizen" ? "served in various capacities" : `held the office of ${officeLabel}`}. NPPs are AI-controlled figures that populate the political landscape.`
    : `${npp.name} is a Non-Player Politician (NPP), an AI-controlled figure that populates the game world. ${officeLabel === "Private Citizen" ? "Currently not holding office" : `Currently serving as ${officeLabel}`}. NPPs run in elections, hold office, and vote on legislation autonomously.`;

  return (
    <div className="min-h-screen bg-background">
      <main className="mx-auto max-w-5xl px-4 sm:px-6 py-10 space-y-8 overflow-x-hidden">
        {/* Profile header */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900 overflow-hidden">
          <div className="h-1.5 w-full" style={{ backgroundColor: partyHex }} />

          <div className="px-6 py-6 flex flex-col sm:flex-row gap-6 sm:items-start">
            <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl bg-gradient-to-br from-zinc-700 to-zinc-900 text-display font-bold flex items-center justify-center">
              {npp.avatarUrl ? (
                <Image
                  src={npp.avatarUrl}
                  alt={npp.name}
                  fill
                  className="object-cover"
                  unoptimized={bypassNextImageOptimization(npp.avatarUrl)}
                />
              ) : (
                npp.name.charAt(0).toUpperCase()
              )}
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <h1 className="text-heading font-bold tracking-tight truncate">{npp.name}</h1>
                <span className="rounded-full border border-slate-500/40 bg-slate-500/20 px-2 py-0.5 text-body-sm font-semibold uppercase tracking-wider text-slate-400">
                  Non-player politician
                </span>
                {npp.retiredAt && (
                  <span className="rounded-full border border-zinc-600 bg-zinc-800 px-2 py-0.5 text-body-sm font-semibold uppercase tracking-wider text-zinc-400">
                    Retired
                  </span>
                )}
              </div>

              <p className="text-body text-zinc-400 mb-3">{officeLabel}</p>

              <div className="flex flex-wrap gap-2 mb-4">
                {npp.party === "independent" ? (
                  <span
                    className={`rounded-full border px-3 py-1 text-body-sm font-medium ${getPartyColor(npp.party)}`}
                  >
                    Independent
                  </span>
                ) : party ? (
                  <Link
                    href={partyUrl(party.countryId, party.sequentialId)}
                    className={`rounded-full border px-3 py-1 text-body-sm font-medium transition-opacity hover:opacity-75 ${getPartyColor(npp.party, partyColor ?? undefined)}`}
                    style={
                      partyColor
                        ? {
                            borderColor: `${partyColor}60`,
                            color: ensureReadableOnDark(partyColor),
                            backgroundColor: `${partyColor}18`,
                          }
                        : {}
                    }
                  >
                    {party.name}
                  </Link>
                ) : (
                  <span
                    className={`rounded-full border px-3 py-1 text-body-sm font-medium ${getPartyColor(npp.party)}`}
                  >
                    {npp.party.charAt(0).toUpperCase() + npp.party.slice(1)}
                  </span>
                )}

                {affiliation && party && (
                  <CaucusAffiliationBadge
                    affiliation={affiliation}
                    countryId={party.countryId}
                    partyId={String(party.sequentialId)}
                    canViewCaucus
                  />
                )}

                <Link
                  href={regionUrl(npp.countryId ?? "US", npp.homeState)}
                  className="rounded-full border border-zinc-700 bg-zinc-800 px-3 py-1 text-body-sm text-zinc-300 hover:border-zinc-500 transition-colors"
                >
                  {displayCanadianRegionCode(homeState?.name || npp.homeState)}
                </Link>
              </div>

              <p className="text-body text-zinc-400 leading-relaxed italic border-l-2 border-zinc-700 pl-3 max-w-prose">
                {bio}
              </p>
            </div>
          </div>
        </div>

        {/* Cross-pressure forecast (Phase 4 prediction snapshot) */}
        <NppForecastCard nppId={npp._id} />

        {/* Capital actions for authenticated players */}
        {viewerHasCharacter && !npp.retiredAt && (
          <>
            <NppCapitalPanel nppId={npp._id.toString()} nppName={npp.name} />
            <NppDealsPanel nppId={npp._id.toString()} nppName={npp.name} />
          </>
        )}

        {/* Political Standing + Details */}
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 rounded-2xl border border-zinc-800 bg-zinc-900 p-6">
            <h2 className="text-body font-semibold text-zinc-500 mb-4">Political standing</h2>

            <div className="space-y-5">
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-body text-zinc-400">Favorability</span>
                  <span className="font-bold tabular-nums">{favorability.toFixed(1)} / 100</span>
                </div>
                <StatMeter
                  value={favorability}
                  max={100}
                  fillClass={
                    favorability >= 60
                      ? "bg-zinc-300"
                      : favorability >= 40
                        ? "bg-zinc-400"
                        : "bg-zinc-600"
                  }
                />
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-body text-zinc-400">Political influence</span>
                  <span className="font-bold tabular-nums">{influence.toFixed(1)} / 100</span>
                </div>
                <StatMeter value={influence} max={100} fillClass="bg-cyan-400" />
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-6">
            <h2 className="text-body font-semibold text-zinc-500 mb-4">Details</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-body">
                <tbody>
                  <tr>
                    <td className="py-1.5 pr-2 align-top text-zinc-500 font-medium">Office</td>
                    <td className="py-1.5 text-foreground">{officeLabel}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 align-top text-zinc-500 font-medium">Party</td>
                    <td className="py-1.5 text-foreground">{partyName}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 align-top text-zinc-500 font-medium">State</td>
                    <td className="py-1.5 text-foreground">{stateName}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 align-top text-zinc-500 font-medium">Type</td>
                    <td className="py-1.5 text-foreground">Non-player politician</td>
                  </tr>
                  {ledCorporation && (
                    <tr>
                      <td className="py-1.5 pr-2 align-top text-zinc-500 font-medium">CEO of</td>
                      <td className="py-1.5 text-foreground">
                        <Link
                          href={`/corporation/${ledCorporation.sequentialId ?? ""}`}
                          className="text-cyan-400 hover:text-cyan-300 transition-colors"
                        >
                          {ledCorporation.name}
                        </Link>
                        {ledCorporation.tenureStartTurn != null && (
                          <span className="text-zinc-500">
                            {" "}
                            · since turn {ledCorporation.tenureStartTurn}
                          </span>
                        )}
                      </td>
                    </tr>
                  )}
                  {ledCorporation && ceoStyleLabel && (
                    <tr>
                      <td className="py-1.5 pr-2 align-top text-zinc-500 font-medium">CEO style</td>
                      <td className="py-1.5 text-foreground">{ceoStyleLabel}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Executive Track Record & CEO Stats */}
        {showExecutiveCard && (
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-6 space-y-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-body font-semibold text-zinc-500">
                Executive track record &amp; CEO stats
              </h2>
              {ceoStyleLabel && (
                <span className="text-body-sm text-zinc-400">
                  Style: <strong className="text-foreground">{ceoStyleLabel}</strong>
                </span>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-lg bg-zinc-950/40 border border-zinc-800 p-4 space-y-1">
                <p className="text-body-sm font-semibold text-zinc-500 uppercase tracking-wider">
                  Executive tier
                </p>
                <p className="text-heading font-bold tabular-nums text-amber-400">
                  L{primaryCeoLevel}
                  <span className="ml-2 text-body-sm font-normal text-zinc-400">
                    cap {profitShareCapPct}% profit share
                  </span>
                </p>
                <p className="text-body-sm text-zinc-500">
                  {nextGate == null
                    ? "Maximum executive tier reached."
                    : nextGate.minTurns != null && nextGate.minRelMarginPp != null
                      ? `Next (L${nextGate.nextLevel}): ${nextGate.minTurns}t, +${nextGate.minRelMarginPp}pp vs peers${nextGate.minKpisMet ? `, ${nextGate.minKpisMet}+ KPIs` : ""}`
                      : `Next (L${nextGate.nextLevel}): grows with turns, peer margin, and KPIs.`}
                </p>
              </div>

              <div className="rounded-lg bg-zinc-950/40 border border-zinc-800 p-4 space-y-1.5">
                <p className="text-body-sm font-semibold text-zinc-500 uppercase tracking-wider">
                  Operating effects
                </p>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-body-sm">
                  <dt className="text-zinc-500">Overhead</dt>
                  <dd className="text-right font-mono tabular-nums text-foreground">
                    {activeOverheadDiscountPp > 0
                      ? `-${activeOverheadDiscountPp}pp`
                      : `Up to -${Math.min(100, (primaryCeoLevel - 1) * 10)}%`}
                  </dd>
                  <dt className="text-zinc-500">Pricing speed</dt>
                  <dd className="text-right font-mono tabular-nums text-foreground">
                    {Math.round(activeComp.pricingStepScale * 100)}%
                  </dd>
                  <dt className="text-zinc-500">Logistics</dt>
                  <dd className="text-right font-mono tabular-nums text-foreground">
                    {activeComp.logisticsHeadroomTarget > 0 ? "+1 slot ahead" : "Standard"}
                  </dd>
                  <dt className="text-zinc-500">Cadence</dt>
                  <dd className="text-right font-mono tabular-nums text-foreground">
                    {activeComp.strategyCadenceDelta < 0
                      ? `${Math.abs(activeComp.strategyCadenceDelta)}t faster`
                      : activeComp.strategyCadenceDelta > 0
                        ? `+${activeComp.strategyCadenceDelta}t slower`
                        : "Standard"}
                  </dd>
                </dl>
              </div>

              <div className="rounded-lg bg-zinc-950/40 border border-zinc-800 p-4 space-y-1.5">
                <p className="text-body-sm font-semibold text-zinc-500 uppercase tracking-wider">
                  Current mandate
                </p>
                {ledCorporation ? (
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-body-sm">
                    <dt className="text-zinc-500">Alignment</dt>
                    <dd className="whitespace-nowrap text-right font-mono tabular-nums text-foreground">
                      {activeAlignment}/100 · {activeAlignEffects.band}
                    </dd>
                    <dt className="text-zinc-500">Pay tier</dt>
                    <dd className="text-right capitalize text-foreground">{activeTier}</dd>
                    <dt className="text-zinc-500">Daily pay</dt>
                    <dd className="text-right font-mono tabular-nums text-foreground">
                      {ledCorporation.ceoSalary != null
                        ? `${ledCorporation.ceoSalary.toLocaleString("en-US")}/d`
                        : "Unset"}
                    </dd>
                    <dt className="text-zinc-500">Governance</dt>
                    <dd className="text-right font-mono text-foreground">
                      Grade {ledCorporation.governanceGrade ?? "C"}
                    </dd>
                  </dl>
                ) : (
                  <p className="text-body-sm text-zinc-400">
                    Currently available for appointment as an NPP subsidiary CEO.
                  </p>
                )}
              </div>
            </div>

            {trackRows.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-body-sm">
                  <thead>
                    <tr className="border-b border-zinc-800 text-left text-zinc-500">
                      <th className="py-2 pr-3 font-medium">Industry lane</th>
                      <th className="py-2 px-3 text-right font-medium">Level</th>
                      <th className="py-2 px-3 text-right font-medium">Turns</th>
                      <th className="py-2 px-3 text-right font-medium">Vs peers</th>
                      <th className="py-2 pl-3 text-right font-medium">Mandate KPIs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {trackRows.map((row) => (
                      <tr key={row.lane}>
                        <td className="py-2 pr-3 capitalize text-foreground">
                          {row.lane.replace(/_/g, " ")}
                          {ledCorporation?.lane === row.lane && (
                            <span className="ml-2 text-zinc-500">(active)</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-amber-400">
                          L{row.level}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-zinc-300">
                          {row.turns.toLocaleString("en-US")}
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-mono tabular-nums ${
                            row.relMarginPp >= 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {row.relMarginPp >= 0 ? `+${row.relMarginPp}` : row.relMarginPp}pp
                        </td>
                        <td className="py-2 pl-3 text-right font-mono tabular-nums text-zinc-300">
                          {row.kpisMet} met · {row.kpisMissed} missed
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Political Record & Memory (Engine 7) */}
        <div className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-6">
          <h2 className="text-section font-semibold text-foreground mb-2">
            Political Record & Memory
          </h2>
          <p className="text-body-sm text-zinc-300 mb-4">{careerHeadline}</p>
          {memoryEvents.length > 0 ? (
            <div className="space-y-2">
              {memoryEvents.map(({ event, weight }, idx) => (
                <div
                  key={`${event.kind}-${event.actorId}-${event.turn}-${idx}`}
                  className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2 text-body-sm"
                >
                  <span className="text-zinc-200">{event.summary}</span>
                  <span
                    className={`shrink-0 font-mono text-caption ${toneText(toneForDelta(weight))}`}
                  >
                    {weight >= 0 ? `+${weight}` : weight} (T{event.turn})
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-body-sm text-zinc-500">
              No recent major political grievances or favors on record.
            </p>
          )}
          {(memoryTies.allies.length > 0 || memoryTies.rivals.length > 0) && (
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-body-sm">
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/30 p-3">
                <p
                  className={`text-caption font-semibold uppercase tracking-wider mb-1 ${toneText("gain")}`}
                >
                  Trusted Allies
                </p>
                {memoryTies.allies.length > 0 ? (
                  <ul className="space-y-1 text-zinc-300">
                    {memoryTies.allies.map((ally) => (
                      <li key={`${ally.actorKind}:${ally.actorId}`}>
                        {ally.latestSummary} (
                        {ally.affinity > 0 ? `+${ally.affinity}` : ally.affinity})
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-zinc-500">None yet</p>
                )}
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/30 p-3">
                <p
                  className={`text-caption font-semibold uppercase tracking-wider mb-1 ${toneText("loss")}`}
                >
                  Active Grievances
                </p>
                {memoryTies.rivals.length > 0 ? (
                  <ul className="space-y-1 text-zinc-300">
                    {memoryTies.rivals.map((rival) => (
                      <li key={`${rival.actorKind}:${rival.actorId}`}>
                        {rival.latestSummary} ({rival.affinity})
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-zinc-500">None</p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Economic Data */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-6">
          <h2 className="text-body font-semibold text-zinc-500 mb-4">Economic data</h2>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-lg bg-zinc-950/40 border border-zinc-800 p-4">
              <p className="text-body-sm font-semibold text-zinc-500 uppercase tracking-wider mb-1">
                Campaign funds
              </p>
              <p className="text-heading font-bold tabular-nums text-emerald-400">
                {formatMoney(funds, { compact: true, symbol: nppCurrencySymbol })}
              </p>
            </div>

            <div className="rounded-lg bg-zinc-950/40 border border-zinc-800 p-4">
              <p className="text-body-sm font-semibold text-zinc-500 uppercase tracking-wider mb-1">
                Donor base level
              </p>
              <p className="text-heading font-bold tabular-nums">
                {donorBaseLevel} / {NPP_MAX_DONOR_BASE_LEVEL}
              </p>
            </div>

            <div className="rounded-lg bg-zinc-950/40 border border-zinc-800 p-4">
              <p className="text-body-sm font-semibold text-zinc-500 uppercase tracking-wider mb-2">
                Action points
              </p>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-heading font-bold tabular-nums">{actionPoints}</span>
                <span className="text-body-sm text-zinc-500">/ 100</span>
              </div>
              <StatMeter value={actionPoints} max={100} fillClass="bg-amber-400" />
            </div>
          </div>
          <PublicFinancialDisclosuresPanel disclosures={disclosures} />
        </div>

        {/* Personality Traits */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-6">
          <h2 className="text-body font-semibold text-zinc-500 mb-4">Personality traits</h2>
          <div className="space-y-5">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-body text-zinc-400">Loyalty</span>
                <span className="font-bold tabular-nums">{loyalty} / 100</span>
              </div>
              <StatMeter value={loyalty} max={100} fillClass="bg-blue-400" />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-body text-zinc-400">Ambition</span>
                <span className="font-bold tabular-nums">{ambition} / 100</span>
              </div>
              <StatMeter value={ambition} max={100} fillClass="bg-violet-400" />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-body text-zinc-400">Stubbornness</span>
                <span className="font-bold tabular-nums">{stubbornness} / 100</span>
              </div>
              <StatMeter value={stubbornness} max={100} fillClass="bg-orange-400" />
            </div>
          </div>
          <PublicFinancialDisclosuresPanel disclosures={disclosures} />
        </div>

        {/* Policy Positions */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-6">
          <h2 className="text-body font-semibold text-zinc-500 mb-4">Policy positions</h2>
          <div className="grid gap-6 sm:grid-cols-2">
            <div className="rounded-lg bg-zinc-950/40 p-4">
              <PolicyDisplay label="Economic" axis="economic" value={npp.policies?.economic ?? 0} />
            </div>
            <div className="rounded-lg bg-zinc-950/40 p-4">
              <PolicyDisplay label="Social" axis="social" value={npp.policies?.social ?? 0} />
            </div>
          </div>
          <PublicFinancialDisclosuresPanel disclosures={disclosures} />
        </div>

        {/* Footer note */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 px-5 py-3 text-center">
          <p className="text-body-sm text-zinc-500">AI-controlled politician</p>
        </div>

        <div>
          <Link
            href="/politicians"
            className="text-body text-zinc-500 hover:text-zinc-300 transition-colors"
          >
            ← Back to politicians
          </Link>
        </div>
      </main>
    </div>
  );
}
