import { billsCollection } from "@/lib/db/repositories/bills";
import { publishNppBillVotes, type NppBillVotePublication } from "./publishBillVotes";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { constitutionalConsentForce } from "@/lib/referendum/rules/consent";
import { earmarkVoteSwayBonus } from "@/lib/appropriations/rules/earmarkRiders";

// src/lib/turn/npp/billVoting.ts
/**
 * NPP Bill Voting
 *
 * Deterministic cross-pressure voting for NPP elected officials in the
 * federal legislature (House/Senate). Every vote is `verdictFromForces` over
 * four signed forces (ideology, whip, district, donors), thresholds at ±5.
 * The full force vector is persisted to `nppVotePredictions` for replay.
 *
 * Whips: most specific applicable whip wins (state party, then national),
 * gated by loyalty and stubbornness.
 *
 * Multi-seat NPPs contribute full seatsHeld weight to the tally.
 *
 * Catch-up voting runs every turn so NPPs who gained seats after a bill
 * opened still vote; already-voted NPPs are skipped.
 *
 * Veto overrides disallow abstain; abstain defaults to against.
 *
 * Only federal `bills` are processed here; `stateBills` and
 * stateSenate/regionalCouncil NPPs are not.
 */

import { ObjectId } from "mongodb";
import type { NPPContext } from "./context";
import { resolveWhipForNPP } from "./whipResolution";
import {
  computeCrossPressureForces,
  computePartyLineForce,
  computeWhipForce,
  verdictFromForces,
  type CrossPressureVerdict,
} from "./crossPressure";
import { type CountryId } from "@/lib/constants/countries";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { tallySeatsByParty } from "@/lib/turn/parliamentaryGovernment";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";
import {
  identifyOppositionParty,
  computeOppositionVoteForce,
} from "@/lib/nppAutonomy/oppositionBehavior";
import { loadNppBehaviorPolicy } from "@/lib/singleplayerDifficulty/loadBehaviorPolicy";
import { isBannedParty } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import { NATIONAL_POLICY_STATE_IDS } from "@/lib/policy/nationalStateId";
import { ADDRESS_AGENDA_FORCE_BIAS } from "@/lib/constants/governorOffice";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { resolveNppBillCountryId, resolveNppBillVoterOffices } from "./rules/billVoterOffices";
import {
  aggregateNppMandateWeights,
  russianAssemblyIndividualMandate,
} from "./rules/mandateWeights";
import { resolveBillVoteField, type BillVoteField } from "@/lib/congress/billVoteField";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { cabinetDisciplineForParty } from "@/lib/resetCabinet/loadDiscipline";
import { NPP_ENGINE_6_LEVEL, NPP_ENGINE_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import {
  buildPartyWingProfiles,
  computePartyWingPushback,
  nppWingDivergence,
} from "@/lib/nppAutonomy/v7/rules/partyWings";
import {
  buildHardWhipStrainEvent,
  computeWhipTrustContext,
  shouldRecordHardWhipStrain,
} from "@/lib/nppAutonomy/v7/rules/whipperTrust";
import { dealVoteForceForBill } from "@/lib/nppAutonomy/v7/rules/nppDeals";
import type { NppMemoryEvent } from "@/lib/db/types/npp";
import type { NppPoliticalDeal } from "@/lib/db/types/nppInfluence";
import { nppRelationshipsCollection } from "@/lib/db/repositories/nppRelationships";
import { committedGoalDomains } from "@/lib/nppAutonomy/v5/rules/governingGoals";
import {
  governmentWhipApplies,
  nppGovernmentWhipFor,
  type NppGovernmentWhip,
} from "@/lib/nppAutonomy/v6/rules/governmentWhip";
import {
  buildNppBusinessStakes,
  businessInterestForce,
  businessInterestLabel,
  hasBusinessProvision,
  type NppBusinessStakes,
} from "@/lib/nppAutonomy/v6/rules/businessInterest";
import { oppositionBlocWorthwhile } from "@/lib/nppAutonomy/v6/rules/oppositionBattles";

import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { referendumsCollection } from "@/lib/db/repositories/referendums";
import { governorAddressesCollection } from "@/lib/db/repositories/governorAddresses";
import { loadSwayOffersForVoting } from "@/lib/pacs/commands/sway";
import { consolidateSwayForce } from "@/lib/pacs/rules/sway";
import { loadUnionBillPulls } from "@/lib/unions/billStancePressure";
import { unionPullOnNpp } from "@/lib/unions/rules/billStancePressure";
import { pacRulesForCountry } from "@/lib/pacs/rules/config";

export async function processBillVoting(ctx: NPPContext, publicationAttempt = 0): Promise<number> {
  const {
    db,
    now,
    nppMap,
    nppOfficials,
    activeBills: storedBills,
    billWhips,
    statePartyOrgs,
    legislationTypeMap,
    stateDemographicsMap,
    currentTurn,
  } = ctx;

  const cabinetDiscipline = ctx.cabinetDiscipline ?? [];

  const activeBills = storedBills.map((bill) => ({
    ...bill,
    countryId: resolveNppBillCountryId(bill, ctx.statesById),
  }));
  const legacyConsentIds = activeBills
    .filter(
      (b) =>
        (b.category === "independence" || b.category === "reunification") && !b.referendumConsent
    )
    .map((b) => b._id);
  const legacyRefs = legacyConsentIds.length
    ? await referendumsCollection(db)
        .find(
          {
            $or: [
              { westminsterBillId: { $in: legacyConsentIds } },
              { dailBillId: { $in: legacyConsentIds } },
            ],
          },
          {
            projection: {
              westminsterBillId: 1,
              dailBillId: 1,
              regionId: 1,
              countryId: 1,
              result: 1,
              yesShare: 1,
              partyPositions: 1,
            },
          }
        )
        .toArray()
    : [];
  const legacyConsentSnapshots = new Set<string>();
  for (const bill of activeBills) {
    if (bill.referendumConsent) continue;
    const ref = legacyRefs.find(
      (r) =>
        String(r.westminsterBillId) === String(bill._id) ||
        String(r.dailBillId) === String(bill._id)
    );
    if (ref) {
      legacyConsentSnapshots.add(String(bill._id));
      bill.referendumConsent = {
        regionId: ref.regionId,
        yesShare: ref.result?.finalYesShare ?? ref.yesShare,
        partyPositions: bill.countryId === ref.countryId ? (ref.partyPositions ?? []) : [],
      };
    }
  }
  let votescast = 0;
  const officialsByOfficeType = new Map<string, typeof nppOfficials>();
  for (const official of nppOfficials) {
    const officials = officialsByOfficeType.get(official.officeType) ?? [];
    officials.push(official);
    officialsByOfficeType.set(official.officeType, officials);
  }
  const runtimeCountryOffices = new Map(ctx.runtimeCountryOffices);
  // Standalone callers share the same one-read snapshot as the context loader.
  if (
    ctx.preset === "1991-default" &&
    activeBills.some((bill) => countryHasFeature("ruTurn", bill.countryId)) &&
    !runtimeCountryOffices.has("RU")
  ) {
    runtimeCountryOffices.set("RU", await loadRuntimeCountryOffices(db, "RU", ctx.preset));
  }
  const countryStateByCountry = new Map(
    await Promise.all(
      Array.from(new Set(activeBills.map((bill) => (bill.countryId ?? "US") as CountryId))).map(
        async (countryId) => [countryId, await getCountryState(ctx.db, countryId)] as const
      )
    )
  );

  // Pre-fetch active national (head-of-government) addresses with a
  // non-expired agenda effect, keyed by countryId. Each entry captures the
  // leader's party and the emphasized bill categories. Federal bills
  // sponsored by a co-partisan in an emphasized category pick up a +bias to
  // the ideology force — same mechanic as state agenda bonus, scoped to
  // federal-pipeline bills.
  const nationalStateIds = Object.values(NATIONAL_POLICY_STATE_IDS);
  const addressesByCountry = new Map<CountryId, { partyId: string; categories: Set<string> }[]>();
  if (activeBills.length > 0) {
    const activeNationalAddresses = await governorAddressesCollection(db)
      .find({
        stateId: { $in: nationalStateIds },
        "agendaEffect.expiresAtTurn": { $gt: currentTurn },
      })
      .toArray();
    for (const addr of activeNationalAddresses) {
      if (!addr.agendaEffect) continue;
      const list = addressesByCountry.get(addr.countryId) ?? [];
      list.push({
        partyId: addr.agendaEffect.partyId,
        categories: new Set(addr.emphasizedCategories ?? []),
      });
      addressesByCountry.set(addr.countryId, list);
    }
  }

  // V1.7 opposition: for each formed NPP government (at v1), resolve the
  // governing party and the leader of the opposition. Opposition NPPs bloc-vote
  // against the governing party's bills. Gated per country, so player countries
  // and sub-v1 worlds populate nothing and behave exactly as before.
  // Difficulty behavior policy — one read for the whole phase. Hosted and
  // multiplayer worlds have no singleplayerConfig and resolve to `normal`, whose
  // `oppositionCoordination` is 1, i.e. the shipped bias exactly.
  const behaviorPolicy = await loadNppBehaviorPolicy(db);

  const oppositionByCountry = new Map<
    CountryId,
    { governingPartyId: string; oppositionPartyId: string }
  >();
  // Engine 6.7 (v6): an NPP-led government's soft whip on its own goal bills.
  const governmentWhipByCountry = new Map<CountryId, NppGovernmentWhip>();
  if (activeBills.length > 0) {
    const billCountries = Array.from(
      new Set(activeBills.map((bill) => (bill.countryId ?? "US") as CountryId))
    );
    const govCol = getGovernmentFormationsCollection(db);
    const [autonomyV1Entries, autonomyV6Entries, govDocs] = await Promise.all([
      Promise.all(
        billCountries.map(async (c) => [c, await nppAutonomyAtLeast(db, c, "v1")] as const)
      ),
      Promise.all(
        billCountries.map(
          async (c) => [c, await nppAutonomyAtLeast(db, c, NPP_ENGINE_6_LEVEL)] as const
        )
      ),
      govCol.find({ _id: { $in: billCountries } }).toArray(),
    ]);
    const autonomyV1ByCountry = new Map(autonomyV1Entries);
    const autonomyV6ByCountry = new Map(autonomyV6Entries);
    const govByCountry = new Map(govDocs.map((doc) => [doc._id, doc]));

    for (const countryId of billCountries) {
      if (!autonomyV1ByCountry.get(countryId)) continue;
      const gov = govByCountry.get(countryId);
      if (!gov || gov.status !== "formed" || !gov.governingPartyId) continue;
      const atEngine6 = autonomyV6ByCountry.get(countryId) === true;
      if (atEngine6) {
        const party = ctx.partyByCompositeKey.get(`${countryId}:${gov.governingPartyId}`);
        const goals = gov.governingGoals?.goals;
        const governmentWhip = nppGovernmentWhipFor({
          governingPartyId: gov.governingPartyId,
          nppLed: !gov.pmCharacterId && !!(gov.pmNppId || gov.presidentNppId),
          partyPlayerLed: !!(party?.chairId || party?.viceChairId),
          goalDomains: goals && goals.length > 0 ? committedGoalDomains(goals) : undefined,
        });
        if (governmentWhip) governmentWhipByCountry.set(countryId, governmentWhip);
      }
      // Tallied live from electedOfficials rather than `gov.seatsByParty` — a
      // write-triggered cache refreshed only on specific turn events that can
      // drift arbitrarily far from the real chamber between them (measured:
      // BR/NG summed to 0 against real totals of 513/360). A stale zero here
      // would silently drop the opposition bloc-vote for every NPP in the
      // chamber.
      const seatsByParty = await tallySeatsByParty(db, countryId);
      const opposition = identifyOppositionParty(seatsByParty, gov.governingPartyId);
      if (!opposition) continue;
      // Engine 6.11 (v6): no bloc against a government the bloc cannot defeat.
      if (
        atEngine6 &&
        !oppositionBlocWorthwhile(seatsByParty, [
          gov.governingPartyId,
          ...(gov.coalitionPartyIds ?? []),
        ])
      ) {
        continue;
      }
      oppositionByCountry.set(countryId, {
        governingPartyId: gov.governingPartyId,
        oppositionPartyId: opposition.partyId,
      });
    }
  }

  // Engine 6.8 (v6): the voters' own business stakes, loaded only when a bill
  // in a v6 country carries a sector provision (two batched reads per pass).
  const businessCountries = new Set<CountryId>();
  for (const bill of activeBills) {
    const countryId = (bill.countryId ?? "US") as CountryId;
    if (businessCountries.has(countryId) || !hasBusinessProvision(bill.provisions)) continue;
    if (await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_6_LEVEL))
      businessCountries.add(countryId);
  }
  let stakesByNpp = new Map<string, NppBusinessStakes>();
  if (businessCountries.size > 0) {
    const voterIds = ctx.nppOfficials
      .map((o) => o.nppId)
      .filter((id): id is NonNullable<typeof id> => !!id);
    const corporations = await corporationsCollection(db)
      .find(
        { $or: [{ ceoId: { $in: voterIds } }, { "shareholders.nppId": { $in: voterIds } }] },
        { projection: { ceoId: 1, totalShares: 1, shareholders: 1 } }
      )
      .toArray();
    const sectors =
      corporations.length > 0
        ? await corporateSectorsCollection(db)
            .find(
              { corporationId: { $in: corporations.map((c) => c._id) } },
              {
                projection: {
                  corporationId: 1,
                  sectorType: 1,
                },
              }
            )
            .toArray()
        : [];
    const sectorTypesByCorporation = new Map<string, string[]>();
    for (const sector of sectors) {
      const key = sector.corporationId.toString();
      const list = sectorTypesByCorporation.get(key) ?? [];
      list.push(sector.sectorType, sector.sectorType);
      sectorTypesByCorporation.set(key, list);
    }
    stakesByNpp = buildNppBusinessStakes(
      corporations,
      sectorTypesByCorporation,
      new Set(voterIds.map(String))
    );
  }

  // Engine 6.14 (v6): NPPs whose own business interest decided a vote this pass.
  const publications: NppBillVotePublication[] = [];
  const [swayOffersByBill, unionPullByBill] = await Promise.all([
    loadSwayOffersForVoting(db, activeBills),
    loadUnionBillPulls(db, activeBills),
  ]);

  // Engine 7 (v7): batched whipper relationships, active bill deals, and party wings.
  // Skipped completely when no active bill sits in a v7 country (zero extra cost on v6).
  const v7Countries = new Set<CountryId>();
  for (const bill of activeBills) {
    const countryId = (bill.countryId ?? "US") as CountryId;
    if (v7Countries.has(countryId)) continue;
    if (await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_LEVEL)) {
      v7Countries.add(countryId);
    }
  }
  const wingProfiles = v7Countries.size > 0 ? buildPartyWingProfiles(ctx.allNPPs) : new Map();
  const relScoreByPair = new Map<string, number>();
  const activeDealByBillAndNpp = new Map<string, { relId: string; deal: NppPoliticalDeal }>();
  if (v7Countries.size > 0) {
    const whipperCharIds: ObjectId[] = [];
    const seenChar = new Set<string>();
    const v7BillIdStrs: string[] = [];
    for (const bill of activeBills) {
      const countryId = (bill.countryId ?? "US") as CountryId;
      if (!v7Countries.has(countryId)) continue;
      v7BillIdStrs.push(bill._id.toString());
      for (const w of billWhips.get(bill._id.toString()) ?? []) {
        const cid = w.issuedByCharacterId;
        if (cid && !seenChar.has(cid.toString())) {
          seenChar.add(cid.toString());
          whipperCharIds.push(cid);
        }
      }
    }
    const relOr: Record<string, unknown>[] = [];
    if (whipperCharIds.length > 0) relOr.push({ characterId: { $in: whipperCharIds } });
    if (v7BillIdStrs.length > 0) {
      relOr.push({
        "activeDeal.status": "active",
        "activeDeal.askKind": "bill_vote",
        "activeDeal.askTargetId": { $in: v7BillIdStrs },
      });
    }
    if (relOr.length > 0) {
      const relDocs = await nppRelationshipsCollection(db)
        .find(
          { $or: relOr },
          { projection: { _id: 1, characterId: 1, nppId: 1, relationshipScore: 1, activeDeal: 1 } }
        )
        .toArray();
      for (const doc of relDocs) {
        const pairKey = `${doc.characterId.toString()}:${doc.nppId.toString()}`;
        relScoreByPair.set(pairKey, doc.relationshipScore ?? 0);
        if (
          doc.activeDeal &&
          doc.activeDeal.status === "active" &&
          doc.activeDeal.askKind === "bill_vote"
        ) {
          activeDealByBillAndNpp.set(`${doc.activeDeal.askTargetId}:${doc.nppId.toString()}`, {
            relId: doc._id,
            deal: doc.activeDeal,
          });
        }
      }
    }
  }
  const deliveredDealsByBill = new Map<string, Set<string>>();
  const renegedDealsByBill = new Map<string, Set<string>>();
  const voteTurn = currentTurn ?? 0;

  for (const bill of activeBills) {
    const votesBeforeBill = votescast;
    const billInterestVotes = new Set<string>();
    const billMemoryEvents = new Map<string, NppMemoryEvent[]>();
    const billDeliveredDeals = new Set<string>();
    const billRenegedDeals = new Set<string>();
    const isOtherChamber = bill.status === "active_other";
    const isVetoOverride = bill.status === "veto_override";
    const isJPShugiinOverride = bill.status === "override_shugiin";

    // Bills are country-scoped. US, BR, and others all map their upper chamber
    // to officeType "senate" (likewise "house"), so the global
    // officialsByOfficeType grouping below would otherwise pull every senate
    // NPP across all countries into a single country's bill. Resolve the bill's
    // own country (and its runtime state) once per bill; the per-NPP loop then
    // skips any official from a different country.
    const billCountry = (bill.countryId ?? "US") as CountryId;
    const billRuntime =
      countryStateByCountry.get(billCountry) ?? (await getCountryState(ctx.db, billCountry));

    const isConcurrent = bill.status === "active_both";
    const { officeTypes, lowerOfficeType } = resolveNppBillVoterOffices(
      bill,
      ctx.preset,
      runtimeCountryOffices.get(billCountry)
    );
    const relevantOfficials = officeTypes.flatMap(
      (officeType) => officialsByOfficeType.get(officeType) ?? []
    );

    // Determine vote field — JP override_shugiin uses main "votes" (reset by jpBillLifecycle)
    const voteField = isOtherChamber
      ? "otherChamberVotes"
      : isVetoOverride
        ? "vetoOverrideVotes"
        : "votes";
    /**
     * The vote map THIS official writes into.
     *
     * Per-official for a concurrent bill, not per-bill: an upper-chamber member routed
     * into the lower map would add weight to the wrong tally, and the bill could then
     * pass on votes cast by the other chamber.
     */
    const fieldForOfficial = (officeType: string): BillVoteField =>
      isConcurrent
        ? resolveBillVoteField(bill, { voterOfficeType: officeType, lowerOfficeType })
        : voteField;

    const votesInField = (field: BillVoteField) =>
      (field === "otherChamberVotes"
        ? bill.otherChamberVotes
        : field === "vetoOverrideVotes"
          ? bill.vetoOverrideVotes
          : bill.votes) ?? {};

    /**
     * Whether THIS official's chamber has already closed.
     *
     * The fetch ORs the two deadlines so the bill keeps being polled while either
     * chamber is open, and the engine closes it only when both have run out. Between
     * those two moments one chamber is shut — players are refused there by the vote
     * route's own deadline guard, and without this NPPs would carry on voting into it.
     */
    const closedField = (field: BillVoteField): boolean => {
      if (!isConcurrent) return false;
      return field === "otherChamberVotes"
        ? isVotingDeadlinePassed(
            bill.otherChamberVotingEndsAt,
            ctx.now,
            bill.otherChamberVotingEndsOnTurn,
            ctx.currentTurn
          )
        : isVotingDeadlinePassed(
            bill.votingEndsAt,
            ctx.now,
            bill.votingEndsOnTurn,
            ctx.currentTurn
          );
    };

    // Get whips for this bill
    const whips = billWhips.get(bill._id.toString()) ?? [];

    /**
     * Accumulators keyed by vote field.
     *
     * A single group would land BOTH chambers' votes in `votes`/`votesFor`, leaving
     * `otherChamberVotesFor` at zero — the identical fail-closed symptom the office-type
     * union above exists to fix, which is why the two changes only work together.
     * Non-concurrent bills use exactly one bucket and so write the same shape as before.
     */
    const byField = new Map<
      BillVoteField,
      {
        updates: Record<string, "for" | "against" | "abstain">;
        forW: number;
        againstW: number;
        abstainW: number;
      }
    >();
    const bucket = (field: BillVoteField) => {
      let b = byField.get(field);
      if (!b) {
        b = { updates: {}, forW: 0, againstW: 0, abstainW: 0 };
        byField.set(field, b);
      }
      return b;
    };

    // Predictions to persist for this bill — written in a single bulk op below.
    const predictionOps: Array<{
      nppId: ObjectId;
      forces: {
        ideology: number;
        whip: number;
        district: number;
        donors: number;
        lobbying?: number;
      };
      donorsLabel: string;
      verdict: CrossPressureVerdict;
      resolvedVote: "for" | "against" | "abstain";
    }> = [];

    // Resolve cross-pressure inputs that don't change per NPP.
    const legislationType = bill.legislationTypeId
      ? (legislationTypeMap.get(bill.legislationTypeId) ?? null)
      : null;

    const mandateWeights = aggregateNppMandateWeights(
      billCountry,
      relevantOfficials.flatMap((official) =>
        official.nppId
          ? [
              {
                ownerId: official.nppId.toHexString(),
                countryId: official.countryId ?? "US",
                field: fieldForOfficial(official.officeType),
                seatsHeld: official.seatsHeld ?? 1,
                individualMandateId: russianAssemblyIndividualMandate({
                  id: official._id.toHexString(),
                  countryId: official.countryId ?? "US",
                  officeType: official.officeType,
                  seatId: official.constituencyId,
                }),
              },
            ]
          : []
      )
    );
    const seenNppIds = new Set<string>();
    for (const official of relevantOfficials) {
      if (!official.nppId) continue;
      const nppIdStr = official.nppId.toString();
      if ((official.countryId ?? "US") !== billCountry) continue;
      const officialField = fieldForOfficial(official.officeType);
      const voteIdentity = `${officialField}:${nppIdStr}`;
      if (seenNppIds.has(voteIdentity)) continue;
      seenNppIds.add(voteIdentity);
      const weight = mandateWeights.get(officialField)?.get(nppIdStr) ?? 0;
      if (!weight) continue;
      const nppKey = `npp_${nppIdStr}`;
      // The already-voted check reads THIS official's own map, not the bill's single
      // field: on a concurrent bill the two chambers have separate maps.
      if (closedField(officialField)) continue; // This chamber's clock already ran out
      const previousVote = votesInField(officialField)[nppKey];
      // Legacy provision-less consent votes lacked constitutional pressure.
      // Reconsider only their procedural abstentions, then persist the snapshot.
      const reconsider = legacyConsentSnapshots.has(String(bill._id)) && previousVote === "abstain";
      if (previousVote && !reconsider) continue; // Already voted

      const npp = nppMap.get(official.nppId.toString());
      if (!npp) continue;

      // Technocrat NPPs (isTechnocrat: { $ne: true } at the query layer) are
      // excluded from bill voting — they hold non-partisan office and never
      // cast legislative votes.
      if (npp.isTechnocrat) continue;

      // Country guard: an NPP may only vote on its own country's bills.
      // Cross-country party sequentialId collisions previously leaked foreign
      // NPPs into tallies. npp.countryId is authoritative.
      if ((npp.countryId ?? "US") !== billCountry) continue;

      // One-party-state guard: banned-party NPCs do not vote. Their seat
      // is effectively silent until they regain regime status or lose
      // their seat at next election. Runtime governmentType so a
      // post-Stage-4 conversion immediately lets banned-party NPCs vote
      // again (the regimeStatus itself becomes meaningless after Stage 4
      // since all parties get null status, but the gate ensures we don't
      // silence them in the interim).
      if (billRuntime.governmentType === "onePartyState") {
        const nppParty = ctx.partyByCompositeKey.get(`${billCountry}:${npp.party}`);
        if (isBannedParty({ governmentType: billRuntime.governmentType }, nppParty ?? null)) {
          continue;
        }
      }

      // Find applicable whip (state party first, then national)
      const applicableWhip = resolveWhipForNPP(npp, whips, statePartyOrgs, official.officeType);

      // Compute the four cross-pressure forces and the resulting verdict.
      const homeStateDemographics = stateDemographicsMap.get(npp.homeState) ?? null;
      const isV7Bill = v7Countries.has(billCountry);
      const wingProfile = isV7Bill ? wingProfiles.get(`${billCountry}:${npp.party}`) : undefined;
      const baseCross = computeCrossPressureForces(npp, bill, {
        legislationType,
        homeStateDemographics,
        preset: ctx.preset,
        districtPressureEnabled: ctx.districtPressureEnabled,
        whips: {
          partyWhip: applicableWhip
            ? {
                ...applicableWhip,
                cabinetDiscipline: cabinetDisciplineForParty(
                  cabinetDiscipline,
                  billCountry,
                  npp.party
                ),
              }
            : null,
          caucusWhip: null,
        },
      });
      let forces = baseCross.forces;
      const baseDonorsLabel = baseCross.donorsLabel;

      if (isV7Bill) {
        // Engine 7: ideological party-wing pushback on own-party bills when no player caucus manages the NPP.
        const wingPush = computePartyWingPushback({
          npp,
          profile: wingProfile,
          sponsorParty: bill.sponsorParty,
          billIdeologyForce: forces.ideology,
          hasPlayerCaucus: !!npp.factionId,
        });
        if (wingPush !== 0) {
          forces = {
            ...forces,
            ideology: Math.max(-100, Math.min(100, forces.ideology + wingPush)),
          };
        }

        // Engine 7: scale whip pull by personal trust/memory with the whipper and ideological clash.
        if (applicableWhip) {
          const whipperIdStr = applicableWhip.issuedByCharacterId?.toString() ?? null;
          const relScore = whipperIdStr
            ? (relScoreByPair.get(`${whipperIdStr}:${nppIdStr}`) ?? 0)
            : null;
          const trust = computeWhipTrustContext({
            npp,
            whipDirection: applicableWhip.direction,
            ideologyForce: forces.ideology,
            districtForce: forces.district,
            whipperRelationshipScore: relScore,
            whipperCharacterId: whipperIdStr,
            currentTurn: voteTurn,
            wingDivergence: nppWingDivergence(npp, wingProfile),
          });
          forces = {
            ...forces,
            whip: Math.max(
              -100,
              Math.min(100, Math.round(forces.whip * trust.crossPressureTrustMultiplier))
            ),
          };
        }
      }

      if (bill.referendumConsent)
        forces.ideology = constitutionalConsentForce(bill.referendumConsent, npp.party);

      // Engine 6.8 (v6): the NPP's own companies, folded into the donors bucket.
      // Engine 6.13.1: and named on the forecast, so the conflict is visible.
      let donorsLabel = baseDonorsLabel;
      let businessInterest = 0;
      if (businessCountries.has(billCountry)) {
        const interest = businessInterestForce(bill.provisions, stakesByNpp.get(nppIdStr));
        if (interest !== 0) {
          businessInterest = interest;
          forces.donors = Math.max(-100, Math.min(100, forces.donors + interest));
          donorsLabel = `${baseDonorsLabel}. ${businessInterestLabel(interest)}`;
        }
      }

      // Regional earmark riders give home-state/region legislators a bounded
      // district vote-sway bonus inside the existing cross-pressure vector.
      const earmarkSway = earmarkVoteSwayBonus(bill.earmarkRiders, npp.homeState);
      if (earmarkSway !== 0) {
        forces = {
          ...forces,
          district: Math.max(-100, Math.min(100, forces.district + earmarkSway)),
        };
      }

      // War-entry bills carry a frozen national pressure snapshot. Fold it into
      // the ideology bucket so the existing prediction schema remains replayable:
      // bloc relations can move a close offensive vote, but the bounded force
      // cannot erase party opposition or individual defiance.
      const warEntry = bill.provisions?.find((provision) => provision.type === "join_conflict");
      if (warEntry?.politicalPressure) {
        const loyaltyScale = 0.75 + (npp.personality?.loyalty ?? 50) / 200;
        forces.ideology = Math.max(
          -100,
          Math.min(100, forces.ideology + warEntry.politicalPressure.total * loyaltyScale)
        );
      }

      // National-address agenda bonus on federal bills. Mirrors the state
      // agenda bonus: if a co-partisan national leader has an active address
      // emphasizing the bill's category, every NPP voting on the bill picks
      // up an additive ideology nudge toward "for", clamped to the normal
      // force range.
      const agendaList = bill.countryId ? (addressesByCountry.get(bill.countryId) ?? null) : null;
      if (agendaList && bill.category && bill.sponsorParty) {
        for (const addr of agendaList) {
          if (addr.partyId === bill.sponsorParty && addr.categories.has(bill.category)) {
            forces.ideology = Math.max(
              -100,
              Math.min(100, forces.ideology + ADDRESS_AGENDA_FORCE_BIAS)
            );
            break;
          }
        }
      }

      // Party-line default: when no explicit whip is set, co-partisan NPPs
      // lean FOR their own party's bills. Scaled by compliance so it can be
      // overridden by ideology or an opposition whip.
      if (!applicableWhip) {
        // Engine 6.7 (v6): the government's soft whip replaces the default
        // party-line lean for its members on its own goal bills.
        if (
          governmentWhipApplies(
            governmentWhipByCountry.get(billCountry),
            bill,
            npp.party,
            legislationType?.policyDomain
          )
        ) {
          forces.whip = computeWhipForce(npp, {
            partyWhip: { direction: "for", mode: "soft" },
            caucusWhip: null,
          });
        } else {
          const partyBias = computePartyLineForce(npp, bill.sponsorParty);
          if (partyBias !== 0) {
            forces.ideology = Math.max(-100, Math.min(100, forces.ideology + partyBias));
          }
        }

        // V1.7: the opposition bloc-votes against the governing party's bills.
        const opposition = oppositionByCountry.get(billCountry);
        if (opposition) {
          const oppForce = computeOppositionVoteForce(npp, {
            sponsorParty: bill.sponsorParty,
            governingPartyId: opposition.governingPartyId,
            oppositionPartyId: opposition.oppositionPartyId,
            coordination: behaviorPolicy.oppositionCoordination,
          });
          if (oppForce !== 0) {
            forces.ideology = Math.max(-100, Math.min(100, forces.ideology + oppForce));
          }
        }
      }

      const offersForNpp = swayOffersByBill
        .get(bill._id.toString())
        ?.get(nppIdStr)
        ?.filter((offer) => offer.ballotField === officialField);
      if (offersForNpp?.length) {
        const lobbyingForce = consolidateSwayForce(
          offersForNpp,
          forces.whip,
          pacRulesForCountry(billCountry).maxSwayForce
        );
        if (lobbyingForce !== 0) forces.lobbying = lobbyingForce;
      }

      const unionPull = unionPullByBill.get(bill._id.toString());
      if (unionPull) {
        forces.lobbying =
          (forces.lobbying ?? 0) + unionPullOnNpp(unionPull, npp.policies?.economic);
      }

      // Engine 7: apply active reciprocal bill-vote deal after PAC sway so it is additive.
      const activeDealEntry = isV7Bill
        ? activeDealByBillAndNpp.get(`${bill._id.toString()}:${nppIdStr}`)
        : undefined;
      const dealForce = dealVoteForceForBill(activeDealEntry?.deal, bill._id.toString());
      if (dealForce !== 0 && activeDealEntry) {
        forces = {
          ...forces,
          lobbying: Math.max(-100, Math.min(100, (forces.lobbying ?? 0) + dealForce)),
        };
      }

      const rawVerdict = verdictFromForces(forces);
      // Engine 6.14 (v6): voters notice when an NPP's own companies decided
      // its vote, i.e. the verdict without the interest would differ.
      if (
        businessInterest !== 0 &&
        verdictFromForces({ ...forces, donors: forces.donors - businessInterest }) !== rawVerdict
      ) {
        billInterestVotes.add(nppIdStr);
        if (isV7Bill) {
          const list = billMemoryEvents.get(nppIdStr) ?? [];
          list.push({
            kind: "self_interested_vote",
            actorKind: "party",
            actorId: npp.party,
            weight: -6,
            turn: voteTurn,
            summary: `Business holdings decided vote on ${(bill.title ?? "a sector bill").slice(0, 60)}`,
          });
          billMemoryEvents.set(nppIdStr, list);
        }
      }

      // Engine 7: hard whip overriding strong ideology+district opposition leaves a strain memory.
      if (
        isV7Bill &&
        applicableWhip &&
        shouldRecordHardWhipStrain({
          mode: applicableWhip.mode ?? "hard",
          whipDirection: applicableWhip.direction,
          ideologyForce: forces.ideology,
          districtForce: forces.district,
          resolvedVote: rawVerdict,
        })
      ) {
        const list = billMemoryEvents.get(nppIdStr) ?? [];
        list.push(
          buildHardWhipStrainEvent({
            whipperCharacterId: applicableWhip.issuedByCharacterId?.toString() ?? null,
            partyId: npp.party,
            billTitle: bill.title ?? "a bill",
            turn: voteTurn,
          })
        );
        billMemoryEvents.set(nppIdStr, list);
      }

      // Override votes don't allow abstain (US veto override or JP Shugiin override).
      let vote: "for" | "against" | "abstain" = rawVerdict;
      if ((isVetoOverride || isJPShugiinOverride) && vote === "abstain") {
        vote = "against";
      }

      if (reconsider && vote === previousVote) continue;

      // Record deal delivery only when the actual cast vote matches the promised direction.
      if (activeDealEntry && dealForce !== 0) {
        const promisedDir = activeDealEntry.deal.askDirection ?? "for";
        if (vote === promisedDir) {
          billDeliveredDeals.add(activeDealEntry.relId);
        } else {
          billRenegedDeals.add(activeDealEntry.relId);
        }
      }
      const b = bucket(officialField);
      if (reconsider) b.abstainW -= weight;
      b.updates[nppKey] = vote;
      if (vote === "for") b.forW += weight;
      else if (vote === "against") b.againstW += weight;
      else b.abstainW += weight;

      predictionOps.push({
        nppId: official.nppId,
        forces,
        donorsLabel,
        verdict: rawVerdict,
        resolvedVote: vote,
      });

      votescast++;
    }

    if (byField.size === 0) continue;

    /** Counter names per vote field. Override has no abstain counter. */
    const TALLY: Record<BillVoteField, [string, string, string | null]> = {
      votes: ["votesFor", "votesAgainst", "votesAbstain"],
      otherChamberVotes: [
        "otherChamberVotesFor",
        "otherChamberVotesAgainst",
        "otherChamberVotesAbstain",
      ],
      vetoOverrideVotes: ["vetoOverrideVotesFor", "vetoOverrideVotesAgainst", null],
    };

    // Build update
    const setFields: Record<string, unknown> = { updatedAt: now };
    if (legacyConsentSnapshots.has(String(bill._id)))
      setFields.referendumConsent = bill.referendumConsent;
    const incFields: Record<string, number> = {};
    const observedVotes: Record<string, unknown> = {};
    for (const [field, b] of byField) {
      for (const [k, v] of Object.entries(b.updates)) {
        setFields[`${field}.${k}`] = v;
        const previous = bill[field]?.[k];
        observedVotes[`${field}.${k}`] = previous === undefined ? { $exists: false } : previous;
      }
      const [forKey, againstKey, abstainKey] = TALLY[field];
      incFields[forKey] = b.forW;
      incFields[againstKey] = b.againstW;
      if (abstainKey) incFields[abstainKey] = b.abstainW;
    }

    if (billDeliveredDeals.size > 0) {
      deliveredDealsByBill.set(bill._id.toHexString(), billDeliveredDeals);
    }
    if (billRenegedDeals.size > 0) {
      renegedDealsByBill.set(bill._id.toHexString(), billRenegedDeals);
    }
    publications.push({
      billId: bill._id,
      status: bill.status,
      observedVotes,
      setFields,
      incFields,
      predictions: predictionOps,
      interestNppIds: [...billInterestVotes].map((id) => new ObjectId(id)),
      ...(billMemoryEvents.size > 0
        ? {
            memoryEvents: [...billMemoryEvents.entries()].map(([id, events]) => ({
              nppId: new ObjectId(id),
              events,
            })),
          }
        : {}),
      votesCast: votescast - votesBeforeBill,
    });
  }

  const staleBillIds = new Set<string>();
  const published = await publishNppBillVotes(
    db,
    publications,
    currentTurn ?? (await getCurrentTurn(db)),
    now,
    { staleBillIds }
  );

  // Engine 7: update deal delivery status only for accepted (non-stale) bills.
  const dealRelOps: Array<{
    updateOne: {
      filter: Record<string, unknown>;
      update: Record<string, unknown>;
    };
  }> = [];
  for (const [billIdHex, relIds] of deliveredDealsByBill) {
    if (staleBillIds.has(billIdHex)) continue;
    for (const relId of relIds) {
      dealRelOps.push({
        updateOne: {
          filter: { _id: relId, "activeDeal.status": "active" },
          update: { $set: { "activeDeal.nppDelivered": true, updatedAt: now } },
        },
      });
    }
  }
  for (const [billIdHex, relIds] of renegedDealsByBill) {
    if (staleBillIds.has(billIdHex)) continue;
    for (const relId of relIds) {
      dealRelOps.push({
        updateOne: {
          filter: { _id: relId, "activeDeal.status": "active" },
          update: {
            $set: {
              "activeDeal.status": "expired",
              "activeDeal.nppDelivered": false,
              updatedAt: now,
            },
          },
        },
      });
    }
  }
  if (dealRelOps.length > 0) {
    await nppRelationshipsCollection(db).bulkWrite(dealRelOps, { ordered: false });
  }
  if (staleBillIds.size === 0 || publicationAttempt >= 2) return published;
  const freshBills = await billsCollection(db)
    .find({
      _id: { $in: [...staleBillIds].map((id) => new ObjectId(id)) },
      status: {
        $in: ["active", "active_both", "active_other", "veto_override", "override_shugiin"],
      },
    })
    .toArray();
  if (freshBills.length === 0) return published;
  return (
    published +
    (await processBillVoting({ ...ctx, activeBills: freshBills }, publicationAttempt + 1))
  );
}
