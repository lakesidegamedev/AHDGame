import { Suspense } from "react";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { notFound } from "next/navigation";
import { type Metadata } from "next";
import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import {
  canonicalRegionId,
  COUNTRY_CONFIGS,
  getRegionalBillAssentTitleForState,
  type CountryId,
} from "@/lib/constants/countries";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { GameState } from "@/lib/db/types/gameState";
import type { GovernorAddress } from "@/lib/db/types/governorAddress";
import type { GovernorEndorsement } from "@/lib/db/types/governorEndorsement";
import type { GovernorExecutiveOrder } from "@/lib/db/types/governorExecutiveOrder";
import type { GovernorQueuedBill } from "@/lib/db/types/governorQueuedBill";
import type { LegislationType } from "@/lib/db/types/legislation";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StateBill } from "@/lib/db/types/stateBill";
import type { DevolutionPolicy } from "@/lib/db/types/governorOfficeState";
import { highDesireElectionBonus } from "@/lib/constants/devolution";
import {
  sovereigntyMemberRegionIds,
  sovereigntyRegionIn,
} from "@/lib/referendum/rules/sovereigntyRegions";
import { loadPooledDesire } from "@/lib/referendum/blocMembers";
import { referendumRequestEligibility } from "@/lib/constants/referendum";
import { getReferendumCollection } from "@/lib/db/collections/referendum";
import type { ReferendumPanelData } from "./tabs/devolution/ReferendumPanel";
import { loadIndependenceDesireSnapshots } from "@/lib/governorOffice/devolution/queries";
import { STATE_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import { getGameTime } from "@/lib/time/gameTime";
import { isPrimaryEnded } from "@/lib/elections/phases";
import { ObjectId } from "mongodb";
import {
  getEndorseableElectionTypes,
  getExecutiveOrderNamePlural,
  getSubNationalLegislatureKey,
} from "@/lib/constants/countries";
import { getOfficeState } from "@/lib/governorOffice/queries";
import { resolveOfficeAccess } from "@/lib/governorOffice/access";
import type { ScopedVoteOfficial } from "@/lib/congress/billVoting";
import { resolveStateBillHeadlineTallies } from "@/lib/legislature/stateBillVoteScope";
import { GovernorOfficeClient } from "./GovernorOfficeClient";
import { ADDRESS_COOLDOWN_TURNS } from "@/lib/constants/governorOffice";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { buildPartyIdResolver } from "@/lib/parties/partyMatch";
import { taxSliderRateLabel } from "@/lib/politicalLegislation/taxSlider";
import { officePoolTopUpStatus } from "@/lib/actions/officePoolTopUpRules";
import { resolveRegionOfficeBannerImage } from "@/lib/constants/regionBanner";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { governorExecutiveOrdersCollection } from "@/lib/db/repositories/governorExecutiveOrders";
import { governorAddressesCollection } from "@/lib/db/repositories/governorAddresses";
import { governorEndorsementsCollection } from "@/lib/db/repositories/governorEndorsements";
import { governorLegislationQueueCollection } from "@/lib/db/repositories/governorLegislationQueue";

interface Props {
  params: Promise<{ code: string; id: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { code, id: rawRegionParam } = await params;
  const id = canonicalRegionId(code.toUpperCase(), rawRegionParam);
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) return {};
  const db = await getDb();
  const state = await statesCollection(db).findOne({ _id: id.toUpperCase(), countryId: countryId });
  if (!state) return {};
  return {
    title: `${getRegionalBillAssentTitleForState(countryId, state._id)}'s Office · ${state.name} · A House Divided`,
  };
}

export default async function GovernorOfficePage({ params }: Props) {
  const { code, id: rawRegionParam } = await params;
  const id = canonicalRegionId(code.toUpperCase(), rawRegionParam);
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) notFound();
  const stateId = id.toUpperCase();

  const auth = await getAuthUserWithCharacter();
  if (!auth?.character) notFound();

  const db = await getDb();
  // Neither read depends on the other: the state document names the office, and
  // office access is resolved from (country, state, viewer).
  const [state, access] = await Promise.all([
    statesCollection(db).findOne({ _id: stateId, countryId: countryId }),
    resolveOfficeAccess(db, countryId, stateId, auth.character._id),
  ]);
  if (!state) notFound();

  // Resolve office access. The human holder always qualifies; for an NPP-held
  // office the holding party's State Chair / Vice-Chair (or, only when the state
  // party has neither, the National Chair / Vice-Chair) may manage the
  // institutional tabs (Orders / Legislation / Devolution). Admins may view any
  // office. `access.holder` is the real seat-holder regardless of viewer.
  const isAdmin = auth.isAdmin === true;
  const officeHolder = access.holder;
  // 403-equivalent: surface as notFound so the page silently doesn't exist for
  // viewers who can neither manage it nor admin it.
  if (!access.canManage && !isAdmin) notFound();

  const hasHolderParty = officeHolder?.party != null && Number.isFinite(Number(officeHolder.party));

  const viewerIsHolder = access.viewerIsHolder;
  const viewerCanManage = access.canManage;
  // The office's party (holder's party) drives same-party legislation eligibility
  // so a party officer acting for an NPP-held office resolves the right NPPs.
  const officeParty = access.officeParty;

  // These reads are mutually independent — issue them as one parallel batch
  // instead of a serial chain of round-trips:
  //  - officeState
  //  - bills awaiting the governor's signature/veto
  //  - active executive orders, plus the most-recent terminated ones (history)
  //  - current game turn (relative expiry display)
  //  - legislation types eligible for executive-order targeting (not nationalOnly,
  //    countryScope match, not a tax-rate change)
  //  - most-recent governor address (cooldown countdown + summary)
  const legTypeCountryScope = code.toLowerCase() as LegislationType["countryScope"];
  const subNationalOffice = getSubNationalLegislatureKey(countryId);
  const voteScope = subNationalOffice ? { countryId, officeType: subNationalOffice } : null;
  const allowedRaceTypes = getEndorseableElectionTypes(countryId);
  // One batch for every independent read on this page; fetching them
  // separately costs many round trips on a slow page.
  const [
    holderChar,
    holderNpp,
    holderPartyDoc,
    officeState,
    awaitingAssentBills,
    activeOrders,
    orderHistory,
    gameStateDoc,
    legislationTypes,
    recentAddresses,
    chamberOfficials,
    scopedElections,
    presidentialElection,
    activeEndorsements,
    candidatePartyDocs,
    officePageGameTime,
  ] = await Promise.all([
    officeHolder?.characterId
      ? charactersCollection(db).findOne(
          { _id: officeHolder.characterId },
          { projection: { avatarUrl: 1, userId: 1, sequentialId: 1 } }
        )
      : Promise.resolve(null),
    officeHolder?.isNPP && officeHolder?.nppId
      ? nppsCollection(db).findOne(
          { _id: officeHolder.nppId },
          { projection: { sequentialId: 1, avatarUrl: 1 } }
        )
      : Promise.resolve(null),
    hasHolderParty
      ? politicalPartiesCollection(db).findOne(
          { sequentialId: Number(officeHolder?.party), countryId },
          { projection: { name: 1, abbreviation: 1, color: 1 } }
        )
      : Promise.resolve(null),
    getOfficeState(db, countryId, stateId),
    stateBillsCollection(db)
      .find(
        { stateId, status: "passed" },
        {
          projection: {
            title: 1,
            summary: 1,
            sponsorId: 1,
            sponsorName: 1,
            sponsorParty: 1,
            votesFor: 1,
            votesAgainst: 1,
            votesAbstain: 1,
            votes: 1,
            voteSnapshot: 1,
            passedAt: 1,
          },
        }
      )
      .sort({ passedAt: 1 })
      .toArray(),
    governorExecutiveOrdersCollection(db)
      .find({ countryId, stateId, status: "active" })
      .sort({ issuedAtTurn: -1 })
      .toArray(),
    governorExecutiveOrdersCollection(db)
      .find({
        countryId,
        stateId,
        status: { $in: ["expired", "rescinded", "superseded"] },
      })
      .sort({ issuedAtTurn: -1 })
      .limit(10)
      .toArray(),
    gameStateCollection(db).findOne({ _id: "current" }),
    legislationTypesCollection(db)
      .find({
        nationalOnly: { $ne: true },
        $or: [{ countryScope: legTypeCountryScope }, { countryScope: { $exists: false } }],
      })
      .project<{ _id: string; name: string; policyOptions?: { id: string; name: string }[] }>({
        _id: 1,
        name: 1,
        "policyOptions.id": 1,
        "policyOptions.name": 1,
      })
      .toArray(),
    governorAddressesCollection(db)
      .find({ countryId, stateId })
      .sort({ deliveredAtTurn: -1 })
      .limit(1)
      .toArray(),
    electedOfficialsCollection(db)
      .find({
        state: stateId,
        officeType: subNationalOffice,
        countryId: countryId as ElectedOfficial["countryId"],
      })
      .project<ScopedVoteOfficial>({
        characterId: 1,
        countryId: 1,
        nppId: 1,
        officeType: 1,
        seatsHeld: 1,
      })
      .toArray(),
    electionsCollection(db)
      .find({
        state: stateId,
        countryId,
        status: "active",
        electionType: { $in: allowedRaceTypes },
      })
      .toArray(),
    electionsCollection(db).findOne({ electionType: "president", countryId, status: "active" }),
    governorEndorsementsCollection(db)
      .find({
        countryId,
        stateId,
        endorsedByCharacterId: auth.character._id,
        isActive: true,
      })
      .toArray(),
    politicalPartiesCollection(db)
      .find({ countryId })
      .project<{ sequentialId: number; name: string; color: string; logoUrl?: string }>({
        sequentialId: 1,
        name: 1,
        color: 1,
        logoUrl: 1,
      })
      .toArray(),
    // Use game-clock effective-now so phase labels match turn-based resolution
    // even when real time has drifted ahead of the last successful turn.
    getGameTime(),
  ]);
  // Holder chip data, resolved in the batch above.
  const officeHolderAvatarUrl: string | null =
    holderChar?.avatarUrl ?? holderNpp?.avatarUrl ?? null;
  const officeHolderIsNpp = Boolean(officeHolder?.isNPP && !officeHolder?.characterId);
  const officeHolderProfileHref: string | null = officeHolder?.characterId
    ? `/character/${holderChar?.sequentialId ?? officeHolder.characterId.toString()}`
    : officeHolderIsNpp && officeHolder?.nppId
      ? `/politicians/npp/${holderNpp?.sequentialId ?? officeHolder.nppId.toString()}`
      : null;
  const holderBorderMap = holderChar?.userId
    ? await fetchBordersByUserIds(db, [holderChar.userId])
    : new Map();
  const officeHolderBorder =
    holderChar?.userId != null ? holderBorderMap.get(holderChar.userId.toString()) : undefined;
  const officeHolderBorderKey = officeHolderBorder?.borderKey ?? null;
  const officeHolderTintColor = officeHolderBorder?.tintColor ?? null;
  const officeHolderPartyName: string | null = holderPartyDoc?.name ?? null;
  const officeHolderPartyAbbreviation: string | null = holderPartyDoc?.abbreviation ?? null;
  const officeHolderPartyColor: string | null = holderPartyDoc?.color ?? null;

  const currentTurn = gameStateDoc?.currentTurn ?? 0;
  // Index legislation types by id so the order/history projections below are O(1)
  // lookups instead of a linear scan per row.
  const legislationTypeById = new Map(legislationTypes.map((t) => [t._id, t]));
  const mostRecentAddress = recentAddresses[0] ?? null;
  const availableAtTurn = mostRecentAddress
    ? mostRecentAddress.deliveredAtTurn + ADDRESS_COOLDOWN_TURNS
    : currentTurn;

  // Endorsements + available races within the state — sub-national + any
  // elected federal chambers. The state filter on `elections.state` does the
  // location scoping for federal races (e.g. AZ House seats have state="AZ").
  // Presidential is a special case: the row has `state: "US"` (or the country
  // code), so we fetch it separately and merge — a governor endorses the
  // national race because primary delegates / general electoral votes from
  // their state are at stake.
  const stateElections: Election[] = presidentialElection
    ? [...scopedElections, presidentialElection]
    : scopedElections;
  const electionIds = stateElections.map((e) => e._id);
  const [stateCandidates, resolvePartyId] = await Promise.all([
    electionIds.length
      ? electionCandidatesCollection(db)
          .find({ electionId: { $in: electionIds }, status: "active" })
          .toArray()
      : Promise.resolve([]),
    buildPartyIdResolver(db, countryId),
  ]);
  const myEndorsedCandidateIds = new Set(activeEndorsements.map((e) => e.candidateId.toString()));
  const myParty = auth.character.party;
  const myCanonicalParty = resolvePartyId(myParty);

  const playerCharacterIds = [
    ...new Set(stateCandidates.filter((c) => !c.isNPP && c.characterId).map((c) => c.characterId!)),
  ];
  const playerCharacters = playerCharacterIds.length
    ? await charactersCollection(db)
        .find({ _id: { $in: playerCharacterIds } })
        .project<{ _id: ObjectId; party?: string }>({ _id: 1, party: 1 })
        .toArray()
    : [];
  const currentPartyByCharacterId = new Map(
    playerCharacters.map((c) => [c._id.toString(), c.party ?? null])
  );

  const partyBySeq = new Map(candidatePartyDocs.map((p) => [String(p.sequentialId), p]));

  // Sort by display-priority order from `getEndorseableElectionTypes`:
  // executive (President) → upper chamber → lower chamber → sub-national.
  // Tie-break by senateClass for the staggered US Senate so Class 1 renders
  // before Class 3 within the same chamber.
  const priorityIndex = new Map(allowedRaceTypes.map((t, i) => [t, i] as const));
  const sortedElections = [...stateElections].sort((a, b) => {
    const aPriority = priorityIndex.get(a.electionType as string) ?? 99;
    const bPriority = priorityIndex.get(b.electionType as string) ?? 99;
    if (aPriority !== bPriority) return aPriority - bPriority;
    return (a.senateClass ?? 0) - (b.senateClass ?? 0);
  });

  const availableRaces = sortedElections.map((e) => {
    const baseLabel = formatElectionTypeLabel(e.electionType as string, countryId);
    const suffix = [
      e.senateClass ? `Class ${e.senateClass}` : null,
      e.chamberClass ? `Chamber Class ${e.chamberClass}` : null,
      e.totalSeats && e.totalSeats > 1 ? `${e.totalSeats} seats` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const phase: "primary" | "general" = isPrimaryEnded(
      e,
      officePageGameTime.currentTurn,
      officePageGameTime
    )
      ? "general"
      : "primary";
    return {
      electionId: e._id.toString(),
      title: suffix ? `${baseLabel} · ${suffix}` : baseLabel,
      phase,
      candidates: stateCandidates
        .filter((c) => c.electionId.toString() === e._id.toString())
        .map((c) => {
          const effectiveParty =
            !c.isNPP && c.characterId
              ? (currentPartyByCharacterId.get(c.characterId.toString()) ?? c.party)
              : c.party;
          const canonicalParty = resolvePartyId(effectiveParty);
          const party = canonicalParty ? partyBySeq.get(canonicalParty) : undefined;
          return {
            id: c._id.toString(),
            name: c.characterName,
            party: effectiveParty,
            partyName: party?.name ?? null,
            partyColor: party?.color ?? null,
            partyLogoUrl: party?.logoUrl ?? null,
            isPartyMatch:
              myCanonicalParty != null &&
              canonicalParty != null &&
              myCanonicalParty === canonicalParty,
            alreadyEndorsedByMe: myEndorsedCandidateIds.has(c._id.toString()),
          };
        }),
    };
  });
  const electionTitleById = new Map(availableRaces.map((r) => [r.electionId, r.title]));

  // Legislation queue: pending entry + eligible NPPs (same-party state-legislators).
  const pendingQueue = await governorLegislationQueueCollection(db).findOne({
    countryId,
    stateId,
    status: "pending",
  });

  // In-flight governor bill — once the queue fires, the StateBill carries
  // `proposedByGovernor` and we keep the office's "your bill" slot occupied
  // through the full lifecycle (active → passed → veto_override) until it
  // hits a terminal status (enacted / failed / override_failed / signed).
  // Tied to the office (per-state), not the specific governor character, so a
  // successor sees in-flight bills inherited from their predecessor.
  const inFlightGovernorBill = await stateBillsCollection(db).findOne(
    {
      stateId,
      countryId,
      proposedByGovernor: { $exists: true },
      status: { $nin: STATE_TERMINAL_STATUSES },
    },
    { sort: { proposedAt: -1 } }
  );

  // Use the same drift calculation as the turn engine.
  let devolutionProps: {
    currentValue: number;
    currentTrend: number;
    currentPolicy: DevolutionPolicy;
    westminsterPolicy: DevolutionPolicy;
    policyChangedAtTurn: number | null;
    highDesireElectionBonus: number;
    driverPreview: {
      drivers: {
        policy: number;
        westminsterPolicy: number;
        regionalApproval: number;
        nationalApproval: number;
        inflation: number;
        regionalEconomy: number;
        meanReversion: number;
      };
      delta: number;
      next: number;
      inputs: {
        regionalApproval: number;
        nationalApproval: number;
        inflationPercent: number;
        unemploymentGap: number;
      };
    };
    referendum: ReferendumPanelData;
  } | null = null;
  const sovereignty = sovereigntyRegionIn(countryId, stateId);
  if (sovereignty && (auth.character.countryId ?? "US") === countryId) {
    const snapshot = (await loadIndependenceDesireSnapshots(db, sovereignty.countryId)).find(
      (row) => row.stateId === stateId
    );
    if (snapshot) {
      const { previous, trend, policy, westminsterPolicy, inputs } = snapshot;
      // Current/most-recent referendum for this region + request eligibility.
      const regionKey = sovereignty.regionId;
      const activeRef = await getReferendumCollection(db).findOne({
        regionId: regionKey,
        status: {
          $in: [
            "requested",
            "granted",
            "campaigning",
            "polling",
            "negotiating",
            "crisis",
            "actuating",
          ],
        },
      });
      const lastTerminal = await getReferendumCollection(db)
        .find({
          regionId: regionKey,
          status: { $in: ["declined", "settled", "completed", "cancelled"] },
        })
        .sort({ updatedAt: -1 })
        .limit(1)
        .toArray();
      const displayRef = activeRef ?? lastTerminal[0] ?? null;
      // A bloc asks on the pooled desire of all its states, not this state's alone.
      const requestDesire =
        sovereigntyMemberRegionIds(regionKey).length > 1
          ? ((await loadPooledDesire(db, regionKey)) ?? previous)
          : previous;
      const eligibility = referendumRequestEligibility({
        desire: requestDesire,
        hasActiveReferendum: activeRef != null,
        cooldownReadyAtTurn: lastTerminal[0]?.cooldownReadyAtTurn ?? null,
        currentTurn,
      });
      const referendum: ReferendumPanelData = {
        referendum: displayRef
          ? {
              id: String(displayRef._id),
              status: displayRef.status,
              kind: displayRef.kind,
              yesShare: displayRef.yesShare,
              campaignCloseTurn: displayRef.campaignCloseTurn,
              cooldownReadyAtTurn: displayRef.cooldownReadyAtTurn,
            }
          : null,
        // A region without a successor state keeps its mood but cannot ask.
        eligible: sovereignty.actuates && eligibility.eligible,
        eligibilityReason: sovereignty.actuates
          ? eligibility.reason
          : "A referendum cannot be held until an independent state can be formed.",
      };

      devolutionProps = {
        currentValue: previous,
        currentTrend: trend,
        currentPolicy: policy,
        westminsterPolicy,
        policyChangedAtTurn: officeState?.devolutionPolicyChangedAtTurn ?? null,
        highDesireElectionBonus:
          policy === "independence" && hasHolderParty ? highDesireElectionBonus(previous) : 0,
        driverPreview: {
          drivers: snapshot.drivers,
          delta: snapshot.delta,
          next: snapshot.next,
          inputs,
        },
        referendum,
      };
    }
  }

  let eligibleNpps: Array<{ _id: string; name: string }> = [];
  if (officeParty) {
    const stateSenators = await electedOfficialsCollection(db)
      .find({
        officeType: getSubNationalLegislatureKey(countryId),
        state: stateId,
        isNPP: true,
      })
      .toArray();
    const nppIds = stateSenators.map((s) => s.nppId).filter((x): x is ObjectId => !!x);
    const npps = nppIds.length
      ? await nppsCollection(db)
          .find({ _id: { $in: nppIds }, party: officeParty, retiredAt: null })
          .toArray()
      : [];
    const blocking = npps.length
      ? await stateBillsCollection(db)
          .find({
            sponsorNppId: { $in: npps.map((n) => n._id) },
            status: { $nin: STATE_TERMINAL_STATUSES },
          })
          .project<{ sponsorNppId: ObjectId }>({ sponsorNppId: 1 })
          .toArray()
      : [];
    const blockedSet = new Set(blocking.map((b) => b.sponsorNppId.toString()));
    eligibleNpps = npps
      .filter((n) => !blockedSet.has(n._id.toString()))
      .map((n) => ({ _id: n._id.toString(), name: n.name }));
  }

  const inFlightTally = inFlightGovernorBill
    ? resolveStateBillHeadlineTallies(inFlightGovernorBill, chamberOfficials, voteScope)
    : null;

  return (
    <Suspense fallback={<div className="min-h-screen bg-background" />}>
      <GovernorOfficeClient
        legislationVersion={
          resetSystemVersionsForCountry(gameStateDoc, RESET_V2_READY, countryId).legislation
        }
        countryId={countryId}
        stateId={stateId}
        stateName={state.name}
        bannerSrc={
          resolveRegionOfficeBannerImage(countryId, stateId, state.bannerImage ?? null) ?? null
        }
        regionalTitle={
          countryId === COUNTRY_CONFIGS.US.id && officeHolder?.isActing
            ? "Acting Governor"
            : getRegionalBillAssentTitleForState(countryId, stateId)
        }
        lieutenantGovernor={
          countryId === COUNTRY_CONFIGS.US.id
            ? {
                name: officeHolder?.lieutenantGovernor?.name ?? null,
                canAppoint: viewerIsHolder && !officeHolder?.isActing,
              }
            : undefined
        }
        // Resolved here so the overview card title does not pull the client
        // country config into the browser for one label.
        ordersLabel={getExecutiveOrderNamePlural(countryId)}
        officeHolderName={officeHolder?.characterName ?? null}
        officeHolderProfileHref={officeHolderProfileHref}
        officeHolderIsNpp={officeHolderIsNpp}
        officeHolderAvatarUrl={officeHolderAvatarUrl}
        officeHolderBorderKey={officeHolderBorderKey}
        officeHolderTintColor={officeHolderTintColor}
        officeHolderPartyName={officeHolderPartyName}
        officeHolderPartyAbbreviation={officeHolderPartyAbbreviation}
        officeHolderPartyColor={officeHolderPartyColor}
        viewerIsAdmin={isAdmin}
        viewerIsHolder={viewerIsHolder}
        viewerCanManage={viewerCanManage}
        gubernatorialActions={officeState?.gubernatorialActions ?? 0}
        lastActionGrantedTurn={officeState?.lastActionGrantedTurn ?? 0}
        topUp={
          viewerIsHolder
            ? officePoolTopUpStatus(
                officeState?.lastGubernatorialActionTopUpTurn,
                currentTurn,
                auth.character.actions
              )
            : null
        }
        awaitingAssentBills={awaitingAssentBills.map((b) => {
          const tally = resolveStateBillHeadlineTallies(b, chamberOfficials, voteScope);
          return {
            _id: b._id.toString(),
            title: b.title,
            summary: b.summary,
            sponsorId: b.sponsorId?.toString() ?? null,
            sponsorName: b.sponsorName,
            sponsorParty: b.sponsorParty ?? null,
            votesFor: tally.votesFor,
            votesAgainst: tally.votesAgainst,
          };
        })}
        activeOrders={activeOrders.map((o) => {
          const type = legislationTypeById.get(o.legislationTypeId);
          return {
            _id: o._id!.toString(),
            legislationTypeId: o.legislationTypeId,
            legislationTypeName: type?.name ?? o.legislationTypeId,
            effectDirection: o.effectDirection,
            policyOptionIndexBefore: o.policyOptionIndexBefore,
            policyOptionIndexAfter: o.policyOptionIndexAfter,
            policyOptionNameBefore:
              o.taxRateBefore !== undefined
                ? taxSliderRateLabel(o.taxRateBefore)
                : (type?.policyOptions?.[o.policyOptionIndexBefore]?.name ?? null),
            policyOptionNameAfter:
              o.taxRateAfter !== undefined
                ? taxSliderRateLabel(o.taxRateAfter)
                : (type?.policyOptions?.[o.policyOptionIndexAfter]?.name ?? null),
            expiresAtTurn: o.expiresAtTurn,
            issuedByName: o.issuedByName,
          };
        })}
        orderHistory={orderHistory.map((o) => {
          const type = legislationTypeById.get(o.legislationTypeId);
          return {
            _id: o._id!.toString(),
            legislationTypeId: o.legislationTypeId,
            legislationTypeName: type?.name ?? o.legislationTypeId,
            effectDirection: o.effectDirection,
            policyOptionNameBefore:
              o.taxRateBefore !== undefined
                ? taxSliderRateLabel(o.taxRateBefore)
                : (type?.policyOptions?.[o.policyOptionIndexBefore]?.name ?? null),
            policyOptionNameAfter:
              o.taxRateAfter !== undefined
                ? taxSliderRateLabel(o.taxRateAfter)
                : (type?.policyOptions?.[o.policyOptionIndexAfter]?.name ?? null),
            status: o.status as "expired" | "rescinded" | "superseded",
            issuedAtTurn: o.issuedAtTurn,
            expiresAtTurn: o.expiresAtTurn,
            rescindedAtTurn: o.rescindedAtTurn ?? null,
            issuedByName: o.issuedByName,
          };
        })}
        legislationTypes={legislationTypes.map((t) => ({ id: t._id, name: t.name }))}
        currentTurn={currentTurn}
        mostRecentAddress={
          mostRecentAddress
            ? {
                deliveredAtTurn: mostRecentAddress.deliveredAtTurn,
                deliveredByName: mostRecentAddress.deliveredByName,
                title: mostRecentAddress.title ?? null,
                body: mostRecentAddress.body ?? null,
                emphasizedCategories:
                  mostRecentAddress.emphasizedCategories ??
                  mostRecentAddress.emphasizedLegislationTypeIds ??
                  [],
                targetDemographicGroupId: mostRecentAddress.targetDemographicGroupId ?? null,
                approvalEffect: {
                  amount: mostRecentAddress.approvalEffect.amount,
                  expiresAtTurn: mostRecentAddress.approvalEffect.expiresAtTurn,
                },
                agendaEffect: mostRecentAddress.agendaEffect
                  ? { expiresAtTurn: mostRecentAddress.agendaEffect.expiresAtTurn }
                  : null,
                demographicEffect: mostRecentAddress.demographicEffect
                  ? {
                      turnoutDelta: mostRecentAddress.demographicEffect.turnoutDelta ?? 0,
                      expiresAtTurn: mostRecentAddress.demographicEffect.expiresAtTurn,
                    }
                  : null,
              }
            : null
        }
        addressAvailableAtTurn={availableAtTurn}
        activeEndorsements={activeEndorsements.map((e) => {
          const p = e.candidatePartyId ? partyBySeq.get(e.candidatePartyId) : undefined;
          return {
            _id: e._id!.toString(),
            electionId: e.electionId.toString(),
            candidateId: e.candidateId.toString(),
            candidateName: e.candidateName,
            electionTitle: electionTitleById.get(e.electionId.toString()) ?? "Election",
            partyId: e.candidatePartyId,
            partyName: p?.name ?? null,
            partyColor: p?.color ?? null,
            partyLogoUrl: p?.logoUrl ?? null,
          };
        })}
        availableRaces={availableRaces}
        legislationActivity={
          inFlightGovernorBill && inFlightTally
            ? {
                kind: "in_flight",
                billId: inFlightGovernorBill._id.toString(),
                title: inFlightGovernorBill.title,
                status: inFlightGovernorBill.status as "active" | "passed" | "veto_override",
                votesFor: inFlightTally.votesFor,
                votesAgainst: inFlightTally.votesAgainst,
                votingEndsAt: inFlightGovernorBill.votingEndsAt?.toISOString() ?? null,
                overrideVotingEndsAt:
                  inFlightGovernorBill.overrideVotingEndsAt?.toISOString() ?? null,
                overrideVotesFor: inFlightTally.overrideVotesFor,
                overrideVotesAgainst: inFlightTally.overrideVotesAgainst,
                sponsorName: inFlightGovernorBill.sponsorName,
                targetNppName: inFlightGovernorBill.sponsorName,
              }
            : pendingQueue
              ? {
                  kind: "pending",
                  queueId: pendingQueue._id!.toString(),
                  title: pendingQueue.title,
                  targetNppName: pendingQueue.targetNppName,
                  queuedAtTurn: pendingQueue.queuedAtTurn,
                }
              : null
        }
        eligibleNpps={eligibleNpps}
        devolution={devolutionProps}
      />
    </Suspense>
  );
}
