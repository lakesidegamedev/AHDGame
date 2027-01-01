// src/lib/turn/npp/context.ts
/**
 * NPP Context Types and Loader
 *
 * Defines the shared NPPContext interface and the loadNPPContext function
 * that loads all required data upfront for consistent NPP turn processing.
 */

import { getDb } from "@/lib/mongodb";
import type { Db, Filter, ObjectId } from "mongodb";
import type {
  NPP,
  Election,
  ElectionCandidate,
  ElectedOfficial,
  Bill,
  StateBill,
  BillWhip,
  StatePartyOrg,
  PoliticalParty,
  LegislationType,
  StateDemographics,
  State,
  GameState,
} from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import { getSubNationalLegislatureKey } from "@/lib/constants/countries";
import { buildNppElectionEligiblePartyKeys } from "@/lib/parties/antiAbuseGuards";
import {
  loadRuntimeCountryOffices,
  type RuntimeCountryOffices,
} from "@/lib/countries/runtimeOffices";
import { resolveNppBillCountryId, resolveNppBillVoterOffices } from "./rules/billVoterOffices";
import { resolveBillVoteField } from "@/lib/congress/billVoteField";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { isBillWhipInCurrentPhase } from "@/lib/congress/billWhipPhase";
import { loadCabinetDiscipline, type CabinetDiscipline } from "@/lib/resetCabinet/loadDiscipline";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { billsCollection } from "@/lib/db/repositories/bills";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";

// ─── Context Types ─────────────────────────────────────────────────────────────

export interface NPPContext {
  cabinetDiscipline?: readonly CabinetDiscipline[];
  now: Date;
  db: Db;

  // NPPs
  allNPPs: NPP[];
  nppMap: Map<string, NPP>;

  // Elections
  openPrimaries: Election[];
  nppCandidacies: Set<string>; // nppIds currently in active candidacies
  candidatesByElection: Map<string, ElectionCandidate[]>;
  /** Queue election-entry inserts into a few bulk upserts on the live turn path. */
  batchCandidateInserts?: boolean;

  // Officials (for bill/speaker voting)
  nppOfficials: ElectedOfficial[];
  officialsByNPP: Map<string, ElectedOfficial[]>;

  // Bills
  activeBills: Bill[];
  billWhips: Map<string, BillWhip[]>; // billId -> whips
  activeStateBills: StateBill[];
  stateBillWhips: Map<string, BillWhip[]>; // stateBillId -> whips

  // State party leaders (for whip lookup)
  statePartyOrgs: Map<string, StatePartyOrg>; // stateId_partyId -> org

  // Party country lookup (for cross-country collision prevention)
  // Maps "countryId:partyId" -> PoliticalParty for proper country matching
  partyByCompositeKey: Map<string, PoliticalParty>;
  // Maps partyId (sequentialId) -> array of countries that have this party
  partyCountries: Map<string, CountryId[]>;
  /**
   * Party keys allowed to file/control NPP election entries this turn.
   * Key format: `${countryId}:${partyId}`. Undefined in older tests means
   * "do not enforce" so unit fixtures stay focused on entry mechanics.
   */
  nppElectionEligiblePartyKeys?: Set<string>;

  // Cross-pressure inputs (Phase 4) — keyed by their respective string IDs.
  // Loaded once per turn so the deterministic resolver doesn't issue per-NPP
  // lookups during bill voting.
  //
  // NOTE: these three maps hold *projected* documents to cut per-turn memory
  // pressure. Only the fields actually read by NPP behavior are populated at
  // runtime; the full type is preserved here so consumers don't need narrower
  // signatures. Read-only fields actually present:
  //   legislationTypeMap → _id, policyDomain, policyOptions
  //   stateDemographicsMap → _id, countryId
  //   statesById → _id, countryId
  // Adding field accesses elsewhere requires extending the projection in
  // loadNPPContext or moving to a separate (unprojected) load.
  legislationTypeMap: Map<string, LegislationType>; // _id -> legislation type
  stateDemographicsMap: Map<string, StateDemographics>; // stateId -> demographics
  statesById: Map<string, State>; // stateId -> state metadata
  /** Current game turn — surfaced here so vote-resolution writes don't issue their own gameState read. */
  currentTurn: number;
  /**
   * The world's reset preset. Legislature SHAPE is preset-dependent (DE's 1953 override
   * flips `bicameral`; TR/ES flip `upperElectionSystem`), so any code resolving a
   * country's chambers needs it. Read off the same gameState fetch as `currentTurn`
   * rather than issuing another.
   */
  preset?: string;
  /** Active office snapshots shared by policy hydration and NPC bill voting. */
  runtimeCountryOffices?: Map<CountryId, RuntimeCountryOffices>;
  /** Kill switch for affinity-derived district pressure (`gameConfig.districtPressureEnabled`). */
  districtPressureEnabled?: boolean;
}

// ─── Context Loader ────────────────────────────────────────────────────────────

export interface NPPContextOptions {
  /** Reuse a caller-owned database handle when earlier phases already loaded it. */
  db?: Db;
  /** When true, include active elections even if primary phase has ended (for admin force-entry) */
  includeGeneralPhase?: boolean;
  /**
   * Wall-clock comparison instant for bill voting windows. Used for the date-based fallback
   * when a bill predates the turn-number migration.
   */
  billDeadlineNow?: Date;
  /**
   * Game-clock current turn. When provided, bill voting queries prefer the turn-number
   * check (`votingEndsOnTurn > currentTurn`) so NPPs only see bills the cron's
   * turn-based resolution would still treat as open.
   */
  currentTurn?: number;
}

/**
 * The national bills an NPP tick may vote on.
 *
 * Exported so the `active_both` branch is directly assertable: this filter is the gate
 * upstream of the entire NPP voting loop, and a missing branch means the loop never sees
 * a concurrent bill at all — every one of them then fails with an empty upper tally and
 * no error anywhere.
 */
export function buildActiveBillFilter(opts: {
  currentTurn?: number;
  now: Date;
}): Record<string, unknown> {
  const stillOpen = (turnField: string, dateField: string) =>
    typeof opts.currentTurn === "number"
      ? {
          $or: [
            { [turnField]: { $gt: opts.currentTurn } },
            { [turnField]: { $exists: false }, [dateField]: { $gt: opts.now } },
          ],
        }
      : { [dateField]: { $gt: opts.now } };

  return {
    $or: [
      { status: "active", ...stillOpen("votingEndsOnTurn", "votingEndsAt") },
      {
        status: "active_other",
        ...stillOpen("otherChamberVotingEndsOnTurn", "otherChamberVotingEndsAt"),
      },
      {
        status: "veto_override",
        ...stillOpen("overrideVotingEndsOnTurn", "overrideVotingEndsAt"),
      },
      // JP Shugiin override uses main votingEndsAt (reset by jpBillLifecycle)
      { status: "override_shugiin", ...stillOpen("votingEndsOnTurn", "votingEndsAt") },
      {
        // Poll while EITHER chamber is open. NESTED, not spread: `stillOpen` returns
        // `{ $or: [...] }` on the turn branch and a FLAT object on the date branch, so
        // spreading two of them drops the first (same key) and spreading their `.$or`
        // arrays throws on the flat branch.
        status: "active_both",
        $or: [
          stillOpen("votingEndsOnTurn", "votingEndsAt"),
          stillOpen("otherChamberVotingEndsOnTurn", "otherChamberVotingEndsAt"),
        ],
      },
    ],
  };
}

/**
 * Attach `policies.domainPositions` to the NPPs that vote this turn, for the
 * legislation types actually on the floor.
 *
 * Loading all ~950 stances per NPP costs 50 MB of BSON per load, twice a turn,
 * for only a handful of entries read. Stance keys are dotted legislation ids,
 * which find() projections cannot address, so the subset is cut server-side
 * with $objectToArray/$filter.
 */
async function hydrateDomainPositions(
  db: Db,
  nppMap: Map<string, NPP>,
  voterIds: ObjectId[],
  bills: ReadonlyArray<Pick<Bill, "legislationTypeId" | "provisions">>
): Promise<void> {
  const legislationTypeIds = new Set<string>();
  for (const bill of bills) {
    if (bill.legislationTypeId) legislationTypeIds.add(bill.legislationTypeId);
    for (const provision of bill.provisions ?? []) {
      const id = (provision as { legislationTypeId?: unknown }).legislationTypeId;
      if (typeof id === "string" && id) legislationTypeIds.add(id);
    }
  }
  if (legislationTypeIds.size === 0 || voterIds.length === 0) return;

  const rows = await nppsCollection(db)
    .aggregate<{ _id: ObjectId; domainPositions: Record<string, number> | null }>([
      { $match: { _id: { $in: voterIds } } },
      {
        $project: {
          domainPositions: {
            $arrayToObject: {
              $filter: {
                input: { $objectToArray: { $ifNull: ["$policies.domainPositions", {}] } },
                as: "stance",
                cond: { $in: ["$$stance.k", [...legislationTypeIds]] },
              },
            },
          },
        },
      },
    ])
    .toArray();
  for (const row of rows) {
    const npp = nppMap.get(row._id.toString());
    if (!npp) continue;
    npp.policies = {
      economic: npp.policies?.economic ?? 0,
      social: npp.policies?.social ?? 0,
      domainPositions: row.domainPositions ?? {},
    };
  }
}

export function collectPendingNppVoterIds(opts: {
  officials: ElectedOfficial[];
  bills: Bill[];
  stateBills: StateBill[];
  states: State[];
  preset?: string;
  runtimeCountryOffices?: Map<CountryId, RuntimeCountryOffices>;
  now: Date;
  currentTurn: number;
}): ObjectId[] {
  const pending = new Map<string, ObjectId>();
  const officialsByCountryAndOffice = new Map<string, ElectedOfficial[]>();
  const officialsByStateAndOffice = new Map<string, ElectedOfficial[]>();
  for (const official of opts.officials) {
    if (!official.nppId) continue;
    const countryId = official.countryId ?? "US";
    const countryKey = `${countryId}|${official.officeType}`;
    const countryRows = officialsByCountryAndOffice.get(countryKey) ?? [];
    countryRows.push(official);
    officialsByCountryAndOffice.set(countryKey, countryRows);
    if (official.state) {
      const stateKey = `${official.state}|${official.officeType}`;
      const stateRows = officialsByStateAndOffice.get(stateKey) ?? [];
      stateRows.push(official);
      officialsByStateAndOffice.set(stateKey, stateRows);
    }
  }

  const statesById = new Map(opts.states.map((state) => [state._id, state]));
  for (const storedBill of opts.bills) {
    const countryId = resolveNppBillCountryId(storedBill, statesById);
    const bill = { ...storedBill, countryId };
    const { officeTypes, lowerOfficeType } = resolveNppBillVoterOffices(
      bill,
      opts.preset,
      opts.runtimeCountryOffices?.get(countryId)
    );
    for (const officeType of officeTypes) {
      const voteField = resolveBillVoteField(bill, {
        voterOfficeType: officeType,
        lowerOfficeType,
      });
      if (
        bill.status === "active_both" &&
        isVotingDeadlinePassed(
          voteField === "otherChamberVotes" ? bill.otherChamberVotingEndsAt : bill.votingEndsAt,
          opts.now,
          voteField === "otherChamberVotes"
            ? bill.otherChamberVotingEndsOnTurn
            : bill.votingEndsOnTurn,
          opts.currentTurn
        )
      ) {
        continue;
      }
      const votes = bill[voteField] ?? {};
      for (const official of officialsByCountryAndOffice.get(`${countryId}|${officeType}`) ?? []) {
        const id = official.nppId!;
        if (!votes[`npp_${id.toString()}`]) pending.set(id.toString(), id);
      }
    }
  }

  const countryByState = new Map(opts.states.map((state) => [state._id, state.countryId]));
  for (const bill of opts.stateBills) {
    const countryId = countryByState.get(bill.stateId);
    if (!countryId) continue;
    const officeType = getSubNationalLegislatureKey(countryId);
    const votes = bill.status === "veto_override" ? (bill.overrideVotes ?? {}) : (bill.votes ?? {});
    for (const official of officialsByStateAndOffice.get(`${bill.stateId}|${officeType}`) ?? []) {
      const id = official.nppId!;
      if (!votes[`npp_${id.toString()}`]) pending.set(id.toString(), id);
    }
  }
  return [...pending.values()];
}

export async function loadNPPContext(now: Date, options?: NPPContextOptions): Promise<NPPContext> {
  const db = options?.db ?? (await getDb());
  const {
    includeGeneralPhase = false,
    billDeadlineNow = now,
    currentTurn: optionsCurrentTurn,
  } = options ?? {};
  const billStillOpen = (turnField: string, dateField: string) =>
    typeof optionsCurrentTurn === "number"
      ? {
          $or: [
            { [turnField]: { $gt: optionsCurrentTurn } },
            { [turnField]: { $exists: false }, [dateField]: { $gt: billDeadlineNow } },
          ],
        }
      : { [dateField]: { $gt: billDeadlineNow } };

  // Election filter: normally only elections still in primary phase,
  // but with includeGeneralPhase, include all active elections.
  // Turn-first (drift-immune, freezes on pause) with a Date fallback,
  // mirroring billStillOpen above.
  const electionFilter: Record<string, unknown> = { status: "active" };
  if (!includeGeneralPhase) {
    electionFilter.$or =
      typeof optionsCurrentTurn === "number"
        ? [
            { primaryEndTurn: { $gt: optionsCurrentTurn } },
            { primaryEndTurn: { $exists: false }, primaryEndTime: { $gt: now } },
          ]
        : [{ primaryEndTime: { $gt: now } }];
  }

  // ── Batch 1: All independent collection loads in parallel ──────────────────
  //
  // NPP projection: enumerated from grepping `npp\.<field>` across every NPP
  // behavior phase + nppBehavior.ts. Drops avatarUrl, gender, ethnicity,
  // currentOffice, generatedAt, createdAt,
  // updatedAt, influenceState, bucketApprovals, sequentialId — none of
  // which are referenced by the behavior pipeline. bucketApprovals on
  // NPPs is the biggest potential drop (Record<string, number> per NPP, can
  // grow with more archetypes). Adding new field accesses requires extending
  // this projection or the next turn quietly reads undefined.
  const [
    allNPPs,
    openPrimaries,
    nppOfficials,
    activeBills,
    activeStateBills,
    statePartyOrgsArr,
    allParties,
    allLegislationTypes,
    allStateDemographics,
    allStates,
  ] = await Promise.all([
    nppsCollection(db)
      .find(
        // Technocrat NPPs (e.g. autonomous central-bank chairs) are hard-excluded
        // from the shared NPP context so they never enter political loops
        // (election entry, federal/state bill voting). The in-memory
        // `npp.isTechnocrat` guards in electionEntry/billVoting/stateBillVoting
        // are defense-in-depth backed by this query-layer filter — see
        // technocratExclusion.test.ts for the contract.
        { retiredAt: null, isTechnocrat: { $ne: true } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            donorBaseLevel: 1,
            electionCooldowns: 1,
            homeState: 1,
            isTechnocrat: 1,
            name: 1,
            party: 1,
            personality: 1,
            lastPartySwitchTurn: 1,
            expelledFromParties: 1,
            // Candidate strength for engine 6.1 placement at v6
            // (nppAutonomy/v6/rules/candidatePlacement.ts).
            politicalInfluence: 1,
            favorability: 1,
            // Executive term limits on NPP entry (executiveTermLimits.ts).
            executiveTermsServed: 1,
            // Engine 7 bounded political memory (max 10 events) and caucus link.
            politicalMemory: 1,
            factionId: 1,
            // The ideology pair only. `policies.domainPositions` is a map of
            // ~950 legislation stances (30 KB of a 31 KB NPP document) and
            // only bill voting reads it, so it is hydrated below for the
            // officials who vote, restricted to the bills on the floor.
            "policies.economic": 1,
            "policies.social": 1,
            retiredAt: 1,
          },
        }
      )
      .toArray() as Promise<NPP[]>,
    electionsCollection(db).find(electionFilter).toArray(),
    electedOfficialsCollection(db)
      .find({ isNPP: true, nppId: { $exists: true } })
      .toArray(),
    billsCollection(db)
      .find(
        buildActiveBillFilter({
          currentTurn: optionsCurrentTurn,
          now: billDeadlineNow,
        }) as Filter<Bill>
      )
      .toArray(),
    stateBillsCollection(db)
      .find({
        $or: [
          { status: "active", ...billStillOpen("votingEndsOnTurn", "votingEndsAt") },
          {
            status: "veto_override",
            ...billStillOpen("overrideVotingEndsOnTurn", "overrideVotingEndsAt"),
          },
        ],
      })
      .toArray(),
    statePartyOrgCollection(db).find({}).toArray(),
    politicalPartiesCollection(db).find({}).toArray(),
    // Phase 4: cross-pressure inputs. Projected to only the fields NPP
    // behavior actually reads (see NPPContext comment) — `legislationTypes`
    // averages 3.9 KB/doc unprojected vs <200 bytes for the policyOptions
    // subset, cutting ~50 MB of in-memory overhead per turn on a 200-doc
    // collection at typical JS object expansion ratios.
    legislationTypesCollection(db)
      .find({}, { projection: { _id: 1, policyDomain: 1, policyOptions: 1 } })
      .toArray() as Promise<LegislationType[]>,
    stateDemographicsCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1 } })
      .toArray() as Promise<StateDemographics[]>,
    statesCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1 } })
      .toArray() as Promise<State[]>,
  ]);

  // Read the current turn for vote-prediction snapshots. Tests that don't seed
  // gameState fall through to 0 — the field is purely informational.
  const [gameStateDoc, gameConfigDoc] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          currentTurn: 1,
          preset: 1,
          resetWorldId: 1,
          resetVersionSeeds: 1,
          metricsSystemVersion: 1,
          cabinetSystemVersion: 1,
          isProcessing: 1,
          processingKind: 1,
          processingTargetTurn: 1,
        },
      }
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { districtPressureEnabled: 1 } }
    ),
  ]);
  const districtPressureEnabled = gameConfigDoc?.districtPressureEnabled !== false;
  const currentTurn = gameStateDoc?.currentTurn ?? 0;
  const cabinetDiscipline = await loadCabinetDiscipline(db, gameStateDoc, optionsCurrentTurn);
  const preset = typeof gameStateDoc?.preset === "string" ? gameStateDoc.preset : undefined;

  const runtimeCountryOffices = new Map<CountryId, RuntimeCountryOffices>();
  const billStatesById = new Map(allStates.map((state) => [state._id, state]));
  if (
    preset === "1991-default" &&
    activeBills.some((bill) =>
      countryHasFeature("ruTurn", resolveNppBillCountryId(bill, billStatesById))
    )
  ) {
    runtimeCountryOffices.set("RU", await loadRuntimeCountryOffices(db, "RU", preset));
  }
  const nppMap = new Map(allNPPs.map((n) => [n._id.toString(), n]));
  const pendingNppVoterIds = collectPendingNppVoterIds({
    officials: nppOfficials,
    bills: activeBills,
    stateBills: activeStateBills,
    states: allStates,
    preset,
    runtimeCountryOffices,
    now,
    currentTurn,
  }).filter((id) => nppMap.has(id.toString()));
  await hydrateDomainPositions(db, nppMap, pendingNppVoterIds, [
    ...activeBills,
    ...activeStateBills,
  ]);
  const statePartyOrgs = new Map(statePartyOrgsArr.map((o) => [o._id, o]));
  const legislationTypeMap = new Map(allLegislationTypes.map((t) => [t._id, t]));
  const stateDemographicsMap = new Map(allStateDemographics.map((s) => [s._id, s]));
  const statesById = new Map(allStates.map((state) => [state._id, state]));

  // Build party lookup maps for cross-country collision prevention
  const partyByCompositeKey = new Map<string, PoliticalParty>();
  const partyCountries = new Map<string, CountryId[]>();
  for (const p of allParties) {
    const countryId = (p.countryId ?? "US") as CountryId;
    const partyId = String(p.sequentialId);
    partyByCompositeKey.set(`${countryId}:${partyId}`, p);
    const existing = partyCountries.get(partyId) ?? [];
    if (!existing.includes(countryId)) {
      existing.push(countryId);
    }
    partyCountries.set(partyId, existing);
  }
  const nppElectionEligiblePartyKeys = buildNppElectionEligiblePartyKeys(
    allParties,
    now,
    currentTurn
  );

  // Group officials by NPP
  const officialsByNPP = new Map<string, ElectedOfficial[]>();
  for (const o of nppOfficials) {
    if (o.nppId) {
      const key = o.nppId.toString();
      if (!officialsByNPP.has(key)) {
        officialsByNPP.set(key, []);
      }
      officialsByNPP.get(key)!.push(o);
    }
  }

  // ── Batch 2: Dependent queries (need results from batch 1) ────────────────
  const primaryIds = openPrimaries.map((e) => e._id);
  const billIds = activeBills.map((b) => b._id);
  const stateBillIds = activeStateBills.map((bill) => bill._id);

  const [allCandidates, allActiveNPPCandidacies, whips, stateBillWhipsArr] = await Promise.all([
    primaryIds.length > 0
      ? electionCandidatesCollection(db)
          .find({ electionId: { $in: primaryIds }, status: "active" })
          .toArray()
      : Promise.resolve([]),
    // Track every active NPP candidacy regardless of the election's phase
    // (primary, general, or upcoming next-cycle). The DB enforces one active
    // candidacy per character via a partial unique index; nppCandidacies must
    // mirror that global invariant, or incumbent-defense / generic fill will
    // attempt a second active insert and throw a duplicate-key error that
    // aborts the whole election-entry pass.
    electionCandidatesCollection(db)
      .find({ isNPP: true, status: "active" })
      .project<{ nppId: import("mongodb").ObjectId }>({ nppId: 1 })
      .toArray(),
    billIds.length > 0
      ? billWhipsCollection(db)
          .find({
            targetType: "bill",
            targetId: { $in: billIds },
            // NPP voting only consumes NPP whips. Legacy rows without `audience` are implicitly NPP.
            $or: [{ audience: "npp" }, { audience: { $exists: false } }],
          })
          .toArray()
      : Promise.resolve([]),
    stateBillIds.length > 0
      ? billWhipsCollection(db)
          .find({
            targetType: "bill",
            targetId: { $in: stateBillIds },
            $or: [{ audience: "npp" }, { audience: { $exists: false } }],
          })
          .toArray()
      : Promise.resolve([]),
  ]);

  // Build candidacies set from ALL active elections (not just open primaries)
  // so NPPs in general-phase elections are correctly blocked from new entries
  const nppCandidacies = new Set<string>();
  for (const c of allActiveNPPCandidacies) {
    if (c.nppId) {
      nppCandidacies.add(c.nppId.toString());
    }
  }

  // Group candidates by election
  const candidatesByElection = new Map<string, ElectionCandidate[]>();
  for (const c of allCandidates) {
    const eid = c.electionId.toString();
    if (!candidatesByElection.has(eid)) {
      candidatesByElection.set(eid, []);
    }
    candidatesByElection.get(eid)!.push(c);
  }

  // Group whips by bill
  const billWhips = new Map<string, BillWhip[]>();
  const activeBillsById = new Map(activeBills.map((bill) => [bill._id.toString(), bill]));
  for (const w of whips) {
    const bid = w.targetId.toString();
    const bill = activeBillsById.get(bid);
    if (bill && !isBillWhipInCurrentPhase(bill, w)) continue;
    if (!billWhips.has(bid)) {
      billWhips.set(bid, []);
    }
    billWhips.get(bid)!.push(w);
  }
  const stateBillWhips = new Map<string, BillWhip[]>();
  for (const w of stateBillWhipsArr) {
    const billId = w.targetId.toString();
    if (!stateBillWhips.has(billId)) {
      stateBillWhips.set(billId, []);
    }
    stateBillWhips.get(billId)!.push(w);
  }

  return {
    now,
    db,
    allNPPs,
    nppMap,
    openPrimaries,
    nppCandidacies,
    candidatesByElection,
    batchCandidateInserts: true,
    cabinetDiscipline,
    nppOfficials,
    officialsByNPP,
    activeBills,
    billWhips,
    activeStateBills,
    stateBillWhips,
    statePartyOrgs,
    partyByCompositeKey,
    partyCountries,
    nppElectionEligiblePartyKeys,
    legislationTypeMap,
    stateDemographicsMap,
    statesById,
    currentTurn,
    preset,
    runtimeCountryOffices,
    districtPressureEnabled,
  };
}
