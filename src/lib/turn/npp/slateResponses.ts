/**
 * Per-turn slate processing, two idempotent coupled passes:
 *
 * 1) processSlateResponses: resolves each invited/legacy-considering
 *    SlateCandidate via decideNPPSlateResponse and writes accepted/declined.
 *
 * 2) fileAcceptedSlateRows: converts each accepted, unfiled SlateCandidate
 *    into an ElectionCandidate and marks the row filed. Called from
 *    processElectionEntry after incumbent defenders re-file but before the
 *    party-pool fallback, so Slate challengers can form a same-party primary.
 */

import { ObjectId } from "mongodb";
import type {
  Election,
  ElectionCandidate,
  ElectionVoteTally,
  PoliticalParty,
  RecruitmentSlate,
  SlateCandidate,
  SlateRefusalReason,
} from "@/lib/db/types";
import type { NPPContext } from "./context";
import { decideNPPSlateResponse } from "./slateResponse";
import { DEFAULT_CANDIDATE_SUPPORT } from "@/lib/elections/engine/electionFormulaFactors";
import {
  materializeSlateAssignmentsFromTemplate,
  prefetchSlateTemplates,
} from "@/lib/db/recruitmentSlateLookup";
import { isElectionTypeEntryBlocked } from "@/lib/elections/nationwideExecutive";
import { isPrimaryClosed } from "@/lib/elections/electionDeadlineFilters";
import { isSpecialCommonsElection } from "@/lib/utils/electionLabels";
import {
  commonsChamberForOffice,
  commonsChamberForSpecial,
} from "@/lib/elections/rules/commonsByElectionChambers";
import { removeWithdrawnCandidateFromTally } from "@/lib/elections/engine/tallyCleaner";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { SLATE_ASSIGNMENT_CAP, isLiveSlateStatus } from "@/lib/slateAssignmentCap";
import {
  canFieldExecutiveCandidate,
  canFieldLegislativeCandidate,
} from "@/lib/turn/onePartyConstraints";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import type { Document } from "mongodb";
import { slateCandidatesCollection } from "@/lib/db/repositories/slateCandidates";
import { recruitmentSlatesCollection } from "@/lib/db/repositories/recruitmentSlates";
import { logger } from "@/lib/observability/logger";

interface SlateResponseSummary {
  rowsConsidered: number;
  accepted: number;
  declined: number;
}

interface SlateFilingSummary {
  rowsConsidered: number;
  filed: number;
  skipped: number;
  /** Auto-picked same-party NPPs withdrawn to make room for a chair's pick. */
  displaced: number;
}

export async function syncPersistentSlateAssignments(ctx: NPPContext): Promise<number> {
  const { db, now, openPrimaries, partyByCompositeKey } = ctx;

  // 1) Build the full matrix of (election, party) pairs that qualify.
  const pairs: { election: Election; party: PoliticalParty }[] = [];
  const parties = Array.from(partyByCompositeKey.values());
  for (const election of openPrimaries) {
    if (election.electionType === "president") continue;
    if (isElectionTypeEntryBlocked(election.electionType)) continue;
    const electionCountry = election.countryId ?? "US";
    for (const party of parties) {
      const partyCountry = (party.countryId ?? "US") as PoliticalParty["countryId"];
      if (partyCountry !== electionCountry) continue;
      if (
        ctx.nppElectionEligiblePartyKeys &&
        !ctx.nppElectionEligiblePartyKeys.has(`${partyCountry}:${party.sequentialId}`)
      ) {
        continue;
      }
      pairs.push({ election, party });
    }
  }
  if (pairs.length === 0) return 0;

  // 2) Batch-fetch any existing slates for these (party, election) pairs.
  const electionIds = Array.from(new Set(pairs.map((p) => p.election._id.toString()))).map(
    (id) => new ObjectId(id)
  );
  const partyIds = Array.from(new Set(pairs.map((p) => String(p.party.sequentialId))));
  const existingSlates = await recruitmentSlatesCollection(db)
    .find({
      electionId: { $in: electionIds },
      partyId: { $in: partyIds },
    })
    .toArray();
  const slateKey = (s: RecruitmentSlate) =>
    `${s.countryId}:${s.partyId}:${s.electionId.toString()}`;
  const slateByKey = new Map(existingSlates.map((s) => [slateKey(s), s]));

  // 3) Batch-count candidates for all existing slates in one aggregate.
  const slateIdsWithRows = new Set<string>();
  if (existingSlates.length > 0) {
    const slateObjectIds = existingSlates.map((s) => s._id);
    const counts = await slateCandidatesCollection(db)
      .aggregate<{ _id: ObjectId; count: number }>([
        { $match: { slateId: { $in: slateObjectIds } } },
        { $group: { _id: "$slateId", count: { $sum: 1 } } },
      ])
      .toArray();
    for (const c of counts) {
      if (c.count > 0) slateIdsWithRows.add(c._id.toString());
    }
  }

  // 3b) A template only exists for a pair if there's at least one OTHER
  // recruitmentSlate with the same (country, party, state, electionType) —
  // that's exactly `findLatestSlateTemplate`'s precondition. Pre-load the set
  // of tuples that have ANY slate, once, so step 4 can skip pairs that can't
  // possibly have a template without a per-pair DB round-trip. This was the
  // single biggest turn hotspot (~1.8s): in a pure-NPP world there are zero
  // recruitmentSlates (the slate/recruitment system is player-chair-driven),
  // yet step 4 fired a `findLatestSlateTemplate` query for every one of the
  // hundreds of (election, party) pairs every turn, all returning null. This
  // collapses those hundreds of queries into one (empty here), and even in a
  // player world skips the vast majority of pairs that never had a slate.
  const templateTupleKey = (
    countryId: string,
    partyId: string,
    state: string | null | undefined,
    electionType: string
  ) => `${countryId}:${partyId}:${state ?? ""}:${electionType}`;
  const slateCountries = Array.from(new Set(pairs.map((p) => p.election.countryId ?? "US")));
  const tuplesWithSlate = new Set<string>();
  const slatesForTemplates = await recruitmentSlatesCollection(db)
    .find(
      { countryId: { $in: slateCountries as RecruitmentSlate["countryId"][] } },
      { projection: { countryId: 1, partyId: 1, state: 1, electionType: 1 } }
    )
    .toArray();
  for (const s of slatesForTemplates) {
    tuplesWithSlate.add(templateTupleKey(s.countryId, s.partyId, s.state, s.electionType));
  }

  // 4) Only materialize pairs that are genuinely empty or missing AND could
  // actually source a template. Templates, their rows, and the roster they
  // name are loaded for all such pairs at once rather than five reads a pair.
  const targets: {
    election: Election;
    countryId: CountryId;
    partyId: string;
    existing: RecruitmentSlate | null;
  }[] = [];
  for (const { election, party } of pairs) {
    const electionCountry = election.countryId ?? "US";
    const partyId = String(party.sequentialId);
    const key = `${electionCountry}:${partyId}:${election._id.toString()}`;
    const existing = slateByKey.get(key) ?? null;
    if (existing && slateIdsWithRows.has(existing._id.toString())) {
      continue; // Already has candidates — skip.
    }
    if (
      !tuplesWithSlate.has(
        templateTupleKey(electionCountry, partyId, election.state, election.electionType)
      )
    ) {
      continue; // No slate exists for this (country,party,state,type) — no template possible.
    }
    targets.push({ election, countryId: electionCountry, partyId, existing });
  }
  const prefetched = await prefetchSlateTemplates(db, targets);

  let materialized = 0;
  for (const { election, countryId, partyId, existing } of targets) {
    const slate = await materializeSlateAssignmentsFromTemplate({
      db,
      countryId,
      partyId,
      election,
      now,
      knownEmptySlate: existing,
      prefetched: prefetched.get(`${countryId}:${partyId}:${election._id}`),
    });
    if (slate) materialized += 1;
  }
  return materialized;
}

export async function processSlateResponses(ctx: NPPContext): Promise<SlateResponseSummary> {
  const { db, now, nppMap } = ctx;

  const invitedRows = await slateCandidatesCollection(db)
    .find({ status: { $in: ["invited", "considering"] }, candidateType: "npp" })
    .toArray();
  if (invitedRows.length === 0) {
    return { rowsConsidered: 0, accepted: 0, declined: 0 };
  }

  // Load slates referenced by these invitations in a single query.
  const slateIds = Array.from(new Set(invitedRows.map((r) => r.slateId.toString()))).map(
    (id) => new ObjectId(id)
  );
  const slates = await recruitmentSlatesCollection(db)
    .find({ _id: { $in: slateIds } })
    .toArray();
  const slateById = new Map(slates.map((s) => [s._id.toString(), s]));

  let accepted = 0;
  let declined = 0;
  const bulkOps: import("mongodb").AnyBulkWriteOperation<SlateCandidate>[] = [];

  for (const row of invitedRows) {
    const slate = slateById.get(row.slateId.toString());
    if (!slate || slate.archivedAt) continue;
    const npp = nppMap.get(row.candidateId.toString());
    if (!npp) continue;
    if (
      npp.party !== row.partyId ||
      (npp.countryId ?? "US") !== row.countryId ||
      slate.partyId !== row.partyId ||
      slate.countryId !== row.countryId
    ) {
      bulkOps.push({
        updateOne: {
          filter: { _id: row._id, status: { $in: ["invited", "considering"] } },
          update: {
            $set: {
              status: "declined",
              refusalReason: "npp_unavailable",
              respondedAt: now,
              updatedAt: now,
            },
          },
        },
      });
      declined += 1;
      continue;
    }
    if (
      ctx.nppElectionEligiblePartyKeys &&
      !ctx.nppElectionEligiblePartyKeys.has(`${slate.countryId}:${slate.partyId}`)
    ) {
      bulkOps.push({
        updateOne: {
          filter: { _id: row._id },
          update: {
            $set: {
              status: "declined",
              refusalReason: "cooldown",
              respondedAt: now,
              updatedAt: now,
            },
          },
        },
      });
      declined += 1;
      continue;
    }

    const cooldownExpiry = npp.electionCooldowns?.[row.electionId.toString()]
      ? new Date(npp.electionCooldowns[row.electionId.toString()])
      : null;
    const isIncumbent =
      ctx.officialsByNPP.get(row.candidateId.toString())?.some((o) => {
        if (slate.electionType === "president") return o.officeType === "president";
        const stateMatch = o.state ? o.state === slate.state : true;
        return stateMatch && officeMatchesElection(o.officeType, slate.electionType);
      }) ?? false;

    const decision = decideNPPSlateResponse({
      npp,
      assignerRole: row.assignedByRole ?? null,
      isIncumbent,
      cooldownExpiry,
      now,
    });

    bulkOps.push({
      updateOne: {
        filter: { _id: row._id },
        update: {
          $set: {
            status: decision.status,
            fitScore: decision.fitScore,
            refusalReason: decision.refusalReason,
            respondedAt: now,
            updatedAt: now,
          },
        },
      },
    });

    if (decision.status === "accepted") accepted += 1;
    else declined += 1;
  }

  if (bulkOps.length > 0) {
    await slateCandidatesCollection(db).bulkWrite(bulkOps);
  }

  return {
    rowsConsidered: invitedRows.length,
    accepted,
    declined,
  };
}

/**
 * Map an `ElectedOfficial.officeType` onto the `Election.electionType` it
 * defends. Snap variants defend the same seat as the regular variant.
 */
function officeMatchesElection(officeType: string, electionType: string): boolean {
  if (officeType === electionType) return true;
  if (electionType === "snap_commons" && officeType === "commons") return true;
  if (electionType === "snap_shugiin" && officeType === "shugiin") return true;
  return false;
}

function isIncumbentForElection(ctx: NPPContext, candidateId: string, election: Election): boolean {
  const offices = ctx.officialsByNPP.get(candidateId) ?? [];
  return offices.some((office) => {
    const stateMatch = office.state ? office.state === election.state : true;
    return stateMatch && officeMatchesElection(office.officeType, election.electionType);
  });
}

/**
 * Order the candidates holding one of a party's slots on a race, best claim
 * first.
 *
 * A party may hold at most SLATE_ASSIGNMENT_CAP slots, so when more candidates
 * hold one than the cap allows, this order decides who keeps theirs: a
 * defending incumbent first, then whoever is already on the ballot by how long
 * they have stood, then live slate rows oldest invitation first. Ties break on
 * id so a race resolves the same way on every pass.
 *
 * A player who filed their own candidacy is deliberately absent: they reach a
 * ballot without a chair's permission and spend no party slot. A chair's player
 * pick does hold one, and appears here through its slate row.
 */
function orderPartyHolders(
  ctx: NPPContext,
  election: Election,
  partyId: string,
  liveRows: SlateCandidate[]
): string[] {
  const incumbents: ElectionCandidate[] = [];
  const seated: ElectionCandidate[] = [];
  for (const candidate of ctx.candidatesByElection.get(election._id.toString()) ?? []) {
    if (candidate.party !== partyId || candidate.status !== "active") continue;
    if (candidate.isNPP !== true && candidate.nppId == null) continue;
    if (candidate.nppId && isIncumbentForElection(ctx, candidate.nppId.toString(), election)) {
      incumbents.push(candidate);
    } else {
      seated.push(candidate);
    }
  }
  const byTenure = (a: ElectionCandidate, b: ElectionCandidate) =>
    (a.enteredAt?.getTime() ?? 0) - (b.enteredAt?.getTime() ?? 0) ||
    a.characterId.toString().localeCompare(b.characterId.toString());
  incumbents.sort(byTenure);
  seated.sort(byTenure);

  const rowIds = [...liveRows]
    .sort(
      (a, b) =>
        a.invitedAt.getTime() - b.invitedAt.getTime() ||
        a._id.toString().localeCompare(b._id.toString())
    )
    .map((row) => row.candidateId.toString());

  const ordered: string[] = [];
  for (const holderId of [
    ...incumbents.map((c) => c.characterId.toString()),
    ...seated.map((c) => c.characterId.toString()),
    ...rowIds,
  ]) {
    if (!ordered.includes(holderId)) ordered.push(holderId);
  }
  return ordered;
}

interface SlateTrimSummary {
  /** Distinct (race, party) boards brought back inside the cap. */
  partiesTrimmed: number;
  withdrawn: number;
  tombstoned: number;
}

/**
 * Bring races that are already over the cap back inside it.
 *
 * The filing pass only ever visits races with a pending row, so a board that
 * grew past the cap before the cap existed would otherwise sit there for the
 * rest of its cycle. This sweeps every open primary instead, withdrawing the
 * lowest-ranked holders until the party is inside the cap and tombstoning
 * their slate rows with a reason the chair can read.
 *
 * A player's own candidacy is never withdrawn. A real person's character does
 * not lose its place on a ballot to a rule it never agreed to; the pass takes
 * the next NPP holder instead, and leaves the race over cap rather than touch
 * one.
 */
export async function trimOverCapSlates(ctx: NPPContext): Promise<SlateTrimSummary> {
  const { db, now, openPrimaries, candidatesByElection } = ctx;
  const summary: SlateTrimSummary = { partiesTrimmed: 0, withdrawn: 0, tombstoned: 0 };
  const elections = openPrimaries.filter((election) => {
    if (election.electionType === "president") return false;
    // `openPrimaries` carries general-phase races too when the context was
    // built with `includeGeneralPhase`. The field there is already settled, and
    // a cap is no reason to pull someone off a ballot mid-contest, so the trim
    // only reshapes races whose primary is still open.
    return !isPrimaryClosed(election, ctx.currentTurn, now);
  });
  if (elections.length === 0) return summary;
  const tallyCache = new Map<string, ElectionVoteTally | null>();

  const rows = await slateCandidatesCollection(db)
    .find({ electionId: { $in: elections.map((election) => election._id) } })
    .toArray();
  const liveRowsByRace = new Map<string, SlateCandidate[]>();
  const livePartiesByElection = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!isLiveSlateStatus(row.status)) continue;
    const electionKey = row.electionId.toString();
    const key = `${electionKey}_${row.partyId}`;
    const list = liveRowsByRace.get(key);
    if (list) list.push(row);
    else liveRowsByRace.set(key, [row]);
    const partiesHere = livePartiesByElection.get(electionKey);
    if (partiesHere) partiesHere.add(row.partyId);
    else livePartiesByElection.set(electionKey, new Set([row.partyId]));
  }

  const tombstoneIds: ObjectId[] = [];
  for (const election of elections) {
    const electionKey = election._id.toString();
    const active = (candidatesByElection.get(electionKey) ?? []).filter(
      (candidate) => candidate.status === "active"
    );
    const parties = new Set<string>(active.map((candidate) => candidate.party));
    for (const partyId of livePartiesByElection.get(electionKey) ?? []) parties.add(partyId);

    for (const partyId of parties) {
      const raceKey = `${electionKey}_${partyId}`;
      const liveRows = liveRowsByRace.get(raceKey) ?? [];
      const ordered = orderPartyHolders(ctx, election, partyId, liveRows);
      let overCap = ordered.length - SLATE_ASSIGNMENT_CAP;
      if (overCap <= 0) continue;

      let trimmedHere = 0;
      for (let index = ordered.length - 1; index >= 0 && overCap > 0; index -= 1) {
        const holderId = ordered[index]!;
        const candidacy = active.find((candidate) => candidate.characterId.toString() === holderId);
        // A player on the ballot keeps their place; take the next holder.
        if (candidacy && candidacy.isNPP !== true && candidacy.nppId == null) continue;

        if (candidacy && (await withdrawCandidacyFromRace(ctx, election, candidacy, tallyCache))) {
          summary.withdrawn += 1;
        }
        const tombstones = liveRows.filter((row) => row.candidateId.toString() === holderId);
        if (tombstones.length > 0) {
          for (const row of tombstones) tombstoneIds.push(row._id);
          summary.tombstoned += tombstones.length;
        }
        overCap -= 1;
        trimmedHere += 1;
      }
      if (trimmedHere > 0) {
        summary.partiesTrimmed += 1;
        logger.info("Turn", `Slate cap: trimmed ${trimmedHere} over-cap candidate(s)`, {
          partyId,
          electionType: election.electionType,
          state: election.state,
        });
      }
    }
  }

  if (tombstoneIds.length > 0) {
    await slateCandidatesCollection(db).bulkWrite(
      tombstoneIds.map((rowId) => ({
        updateOne: {
          filter: { _id: rowId },
          update: {
            $set: {
              status: "withdrawn",
              refusalReason: "slate_full",
              respondedAt: now,
              updatedAt: now,
            },
          },
        },
      }))
    );
  }

  return summary;
}

/*
 * Insert ElectionCandidate rows for every accepted slate row that has not yet
 * been filed. Called from `processElectionEntry` after incumbent-defense runs
 * but before the generic party-pool fallback, so accepted slate rows can still
 * create a same-party primary against a defending NPP.
 *
 * A row that cannot file is still tombstoned as `withdrawn`, but carries a
 * `refusalReason` so the slate view can render it instead of hiding it. A
 * silent failure would be indistinguishable from an assignment that never
 * saved.
 *
 * The chair outranks the autopilot: when the party's challenger slot holds an
 * NPP picked by the generic party-pool fallback (no chair-issued slate row of
 * its own), that candidacy is withdrawn and the chair's pick files instead. A
 * slot held by a defending incumbent or another chair-issued slate candidate
 * still wins.
 *
 * Returns counts so the caller can avoid double-filling slots the slate
 * already covered.
 */
export async function fileAcceptedSlateRows(ctx: NPPContext): Promise<SlateFilingSummary> {
  const { db, now, nppMap, candidatesByElection } = ctx;

  const accepted = (
    await slateCandidatesCollection(db)
      .find({ status: "accepted", candidateType: "npp", filedAt: null })
      .toArray()
  ).sort(
    (a, b) =>
      b.updatedAt.getTime() - a.updatedAt.getTime() || b.invitedAt.getTime() - a.invitedAt.getTime()
  );
  if (accepted.length === 0) {
    return { rowsConsidered: 0, filed: 0, skipped: 0, displaced: 0 };
  }

  // Load only the elections still in primary phase — anything past primary
  // shouldn't accept slate-driven filings, and we want the slate row marked
  // skipped so it doesn't keep retrying.
  const electionIds = Array.from(new Set(accepted.map((r) => r.electionId.toString()))).map(
    (s) => new ObjectId(s)
  );
  const elections = await electionsCollection(db)
    .find({ _id: { $in: electionIds } })
    .toArray();
  const electionById = new Map(elections.map((e) => [e._id.toString(), e]));
  const candidateIds = Array.from(new Set(accepted.map((r) => r.candidateId.toString()))).map(
    (id) => new ObjectId(id)
  );
  const activeCandidacies =
    candidateIds.length > 0
      ? await electionCandidatesCollection(db)
          .find({ characterId: { $in: candidateIds }, status: "active" })
          .toArray()
      : [];
  // Keyed by candidate, ALL of their active candidacies. The unique partial
  // index allows only one, but a stale duplicate must not make the pass pick
  // the wrong race: below we prefer the candidacy in the race being filed, so
  // an NPP already correctly seated is marked filed rather than being told the
  // slot is taken by themselves.
  const activeCandidaciesByCandidateId = new Map<string, ElectionCandidate[]>();
  for (const candidacy of activeCandidacies) {
    const key = candidacy.characterId.toString();
    const list = activeCandidaciesByCandidateId.get(key);
    if (list) list.push(candidacy);
    else activeCandidaciesByCandidateId.set(key, [candidacy]);
  }

  // Every slate row on the races this pass touches, serving two questions:
  // which candidates hold a chair-issued row (as opposed to turn-loop
  // carry-forward), and what each party already holds against the cap.
  const slateRowsForElections = await slateCandidatesCollection(db)
    .find({ electionId: { $in: electionIds } })
    .toArray();

  // Which (election, NPP) pairs hold a chair-issued slate row? Used below to
  // tell a chair's candidate apart from one the generic fallback auto-picked.
  // `autoFilled` rows are turn-loop carry-forward, not a chair decision, so
  // they do not confer precedence.
  const chairSlatedKeys = new Set(
    slateRowsForElections
      .filter(
        (r) =>
          r.candidateType === "npp" &&
          (r.status === "accepted" || r.status === "filed") &&
          r.autoFilled !== true
      )
      .map((r) => `${r.electionId.toString()}:${r.candidateId.toString()}`)
  );

  // Live rows per (election, party), the slot-holding half of the cap.
  const liveRowsByRace = new Map<string, SlateCandidate[]>();
  for (const r of slateRowsForElections) {
    if (!isLiveSlateStatus(r.status)) continue;
    const key = `${r.electionId.toString()}_${r.partyId}`;
    const list = liveRowsByRace.get(key);
    if (list) list.push(r);
    else liveRowsByRace.set(key, [r]);
  }

  const entitledHolders = (election: Election, partyId: string): Set<string> =>
    new Set(
      orderPartyHolders(
        ctx,
        election,
        partyId,
        liveRowsByRace.get(`${election._id.toString()}_${partyId}`) ?? []
      ).slice(0, SLATE_ASSIGNMENT_CAP)
    );

  let filed = 0;
  let skipped = 0;
  let displaced = 0;
  const processedCandidateIds = new Set<string>();
  const filedRowIds: ObjectId[] = [];
  const skippedRows: { rowId: ObjectId; reason: SlateRefusalReason }[] = [];
  const queueSkipped = (row: SlateCandidate, reason: SlateRefusalReason) => {
    skippedRows.push({ rowId: row._id, reason });
    skipped += 1;
    // Every skip tombstones the row, which releases its slot. Drop it from the
    // live set now so a row considered later in this same pass can take the
    // place it just vacated, rather than being refused for a slot nobody holds.
    const raceKey = `${row.electionId.toString()}_${row.partyId}`;
    const live = liveRowsByRace.get(raceKey);
    if (live) {
      const index = live.findIndex((candidate) => candidate._id.equals(row._id));
      if (index >= 0) live.splice(index, 1);
    }
  };
  for (const row of accepted) {
    try {
      const candidateKey = row.candidateId.toString();
      if (processedCandidateIds.has(candidateKey)) {
        queueSkipped(row, "already_slated_elsewhere");
        continue;
      }
      processedCandidateIds.add(candidateKey);

      const election = electionById.get(row.electionId.toString());
      const npp = nppMap.get(candidateKey);
      if (!election || !npp || npp.retiredAt) {
        queueSkipped(row, "npp_unavailable");
        continue;
      }
      const electionCountry = election.countryId ?? "US";
      const rowCountry = row.countryId ?? electionCountry;
      const nppCountry = npp.countryId ?? "US";
      if (
        rowCountry !== electionCountry ||
        nppCountry !== electionCountry ||
        npp.party !== row.partyId
      ) {
        queueSkipped(row, "npp_unavailable");
        continue;
      }
      if (election.state && npp.homeState !== election.state) {
        queueSkipped(row, "ineligible_region");
        continue;
      }
      // Commons by-elections fill only vacated seats: skip sitting MPs already
      // holding an in-state Commons seat to avoid double-seating.
      if (isSpecialCommonsElection(election.electionType)) {
        const offices = ctx.officialsByNPP.get(candidateKey) ?? [];
        const chamber = commonsChamberForSpecial(election.electionType);
        const holdsInStateCommonsSeat = offices.some(
          (office) =>
            chamber !== null &&
            commonsChamberForOffice(office.officeType, office.countryId ?? electionCountry) ===
              chamber &&
            office.state === election.state
        );
        if (holdsInStateCommonsSeat) {
          queueSkipped(row, "seat_not_on_ballot");
          continue;
        }
      }
      const slateParty = ctx.partyByCompositeKey.get(`${electionCountry}:${row.partyId}`);
      const opsConfig = COUNTRY_CONFIGS[electionCountry as CountryId];
      if (opsConfig?.governmentType === "onePartyState") {
        if (!canFieldLegislativeCandidate(opsConfig, slateParty ?? null)) {
          queueSkipped(row, "party_restricted");
          continue;
        }
        if (!canFieldExecutiveCandidate(opsConfig, slateParty ?? null, election.electionType)) {
          queueSkipped(row, "party_restricted");
          continue;
        }
      }
      if (
        ctx.nppElectionEligiblePartyKeys &&
        !ctx.nppElectionEligiblePartyKeys.has(`${rowCountry}:${row.partyId}`)
      ) {
        queueSkipped(row, "party_restricted");
        continue;
      }

      if (election.status !== "active" && election.status !== "upcoming") {
        // Keep the manual slate assignment intact for archival/template carryover;
        // once the race is closed this row should stop filing for this cycle but
        // still persist until leadership manually changes it.
        skipped += 1;
        continue;
      }

      // A race stays `status: "active"` all the way through its general phase —
      // status alone never flips when the primary closes. Filing a fresh slate
      // candidate after the primary has resolved would drop them straight into
      // the general election, bypassing the primary entirely. Block it once the
      // primary boundary has passed (turn-first, drift-immune). Like the closed
      // branch above, keep the assignment for template carryover.
      if (isPrimaryClosed(election, ctx.currentTurn, now)) {
        skipped += 1;
        continue;
      }

      const candidacies = activeCandidaciesByCandidateId.get(candidateKey) ?? [];
      const activeCandidacy =
        candidacies.find(
          (candidacy) => candidacy.electionId.toString() === election._id.toString()
        ) ??
        candidacies[0] ??
        null;
      if (activeCandidacy && activeCandidacy.electionId.toString() === election._id.toString()) {
        filedRowIds.push(row._id);
        filed += 1;
        continue;
      }
      if (activeCandidacy && activeCandidacy.electionId.toString() !== election._id.toString()) {
        // A carried-forward auto-filled row is turn-loop persistence, not a chair
        // reassignment order. It must not pull an NPP out of a race they already
        // stand in (for example a chair-filed provincial seat when a new snap
        // race opens). Leave the existing candidacy alone and release the row.
        if (row.autoFilled === true) {
          queueSkipped(row, "in_other_race");
          continue;
        }
        // Slate assignments are chair-issued reassignment orders. When an NPP is
        // already filed elsewhere, the next filing pass moves them out of the
        // old race before seating them in the newly assigned one so the chair's
        // latest instruction wins without waiting for manual cleanup.
        await electionCandidatesCollection(db).updateOne(
          { _id: activeCandidacy._id },
          {
            $set: {
              status: "withdrawn",
              withdrawnAt: now,
            },
          }
        );
        const oldElectionCandidates = candidatesByElection.get(
          activeCandidacy.electionId.toString()
        );
        const oldCandidate = oldElectionCandidates?.find(
          (candidate) => candidate._id.toString() === activeCandidacy._id.toString()
        );
        if (oldCandidate) {
          oldCandidate.status = "withdrawn";
          oldCandidate.withdrawnAt = now;
        }
        ctx.nppCandidacies.delete(row.candidateId.toString());
      }

      const activeSamePartyNpps = (candidatesByElection.get(election._id.toString()) ?? []).filter(
        (candidate) =>
          candidate.party === row.partyId &&
          candidate.status === "active" &&
          candidate.isNPP === true
      );
      const activeIncumbents = activeSamePartyNpps.filter((candidate) =>
        candidate.nppId ? isIncumbentForElection(ctx, candidate.nppId.toString(), election) : false
      );
      const activeChallengers = activeSamePartyNpps.filter(
        (candidate) => !activeIncumbents.includes(candidate)
      );

      // Race capacity. A party may field at most SLATE_ASSIGNMENT_CAP candidates
      // here, players and NPPs drawing on one pool, so a chair can build a slate
      // several deep rather than one pick at a time.
      //
      // When a race is genuinely full, an NPP slot filled by the generic
      // party-pool fallback (neither defending a seat nor holding a chair-issued
      // row) yields so the chair's instruction is not discarded. Below the cap
      // nobody gives way and both simply stand, which is what the primary is for.
      const pendingDisplacements: ElectionCandidate[] = [];
      if (!entitledHolders(election, row.partyId).has(candidateKey)) {
        const displaceable = activeChallengers.filter((candidate) =>
          candidate.nppId
            ? !chairSlatedKeys.has(`${election._id.toString()}:${candidate.nppId.toString()}`)
            : false
        );
        if (displaceable.length === 0) {
          queueSkipped(row, "slate_full");
          continue;
        }
        // Freeing one slot is enough, and the withdrawal is deferred until the
        // insert below has actually landed. Every candidate that could yield is
        // carried, not just the first: a withdrawal can find no live row to act
        // on, and stopping there would leave the race one over its cap.
        pendingDisplacements.push(...displaceable);
      }

      const candidateDoc: Omit<ElectionCandidate, "_id"> = {
        electionId: election._id,
        countryId: electionCountry as ElectionCandidate["countryId"],
        characterId: npp._id,
        characterName: npp.name,
        party: row.partyId,
        status: "active",
        support: DEFAULT_CANDIDATE_SUPPORT,
        enteredAt: now,
        isNPP: true,
        nppId: npp._id,
      };
      await electionCandidatesCollection(db).insertOne(candidateDoc as ElectionCandidate);

      // Mirror the new candidate into the in-memory map so the rest of
      // processElectionEntry sees the slot as filled.
      if (!candidatesByElection.has(election._id.toString())) {
        candidatesByElection.set(election._id.toString(), []);
      }
      candidatesByElection.get(election._id.toString())!.push({
        ...candidateDoc,
        _id: new ObjectId(),
      } as ElectionCandidate);
      ctx.nppCandidacies.add(npp._id.toString());

      // Only now that the chair's candidate is actually on the ballot do the
      // auto-picks it displaces come off it. Withdrawing first would leave the
      // party with no candidate at all if the insert above threw (the active
      // candidacy index can reject it), and the retry is a whole turn away.
      for (const autoPick of pendingDisplacements) {
        if (await withdrawCandidacyFromRace(ctx, election, autoPick)) {
          displaced += 1;
          break; // One slot freed is one slot taken; the rest keep their places.
        }
      }

      filedRowIds.push(row._id);
      filed += 1;
    } catch (error) {
      // Never let one bad row abort the whole filing pass — leave it accepted
      // for retry on the next turn and move on to the others.
      logger.error(
        "Turn",
        `fileAcceptedSlateRows: failed to process slate row ${row._id.toString()}; leaving it for retry`,
        error
      );
      continue;
    }
  }

  if (filedRowIds.length > 0 || skippedRows.length > 0) {
    await slateCandidatesCollection(db).bulkWrite([
      ...filedRowIds.map((rowId) => ({
        updateOne: {
          filter: { _id: rowId },
          update: {
            $set: { status: "filed" as const, filedAt: now, updatedAt: now },
          },
        },
      })),
      ...skippedRows.map(({ rowId, reason }) => ({
        updateOne: {
          filter: { _id: rowId },
          update: {
            $set: {
              status: "withdrawn" as const,
              refusalReason: reason,
              respondedAt: now,
              updatedAt: now,
            },
          },
        },
      })),
    ]);
  }

  return { rowsConsidered: accepted.length, filed, skipped, displaced };
}

/**
 * Withdraw one NPP candidacy from a race and clean up after it.
 *
 * Mark the candidacy withdrawn, scrub the vote tally, archive the campaign,
 * and drop the NPP from the turn's in-memory candidacy state so nothing
 * re-files them. Mirrors the cleanup in `reconcileSlateMoves` and the slate
 * DELETE route.
 *
 * `candidatesByElection` carries persisted candidate ids. Candidates inserted
 * earlier this turn receive their final `_id` before the batched upsert, so
 * the withdrawal can update that row directly.
 */
export async function withdrawCandidacyFromRace(
  ctx: NPPContext,
  election: Election,
  inMemoryCandidate: ElectionCandidate,
  tallyCache?: Map<string, ElectionVoteTally | null>
): Promise<boolean> {
  const { db, now } = ctx;
  const result = await electionCandidatesCollection(db).updateOne(
    {
      _id: inMemoryCandidate._id,
      electionId: election._id,
      status: "active",
    },
    { $set: { status: "withdrawn", withdrawnAt: now } }
  );
  if (result.matchedCount === 0 || result.modifiedCount === 0) return false;

  await removeWithdrawnCandidateFromTally(
    db,
    election._id,
    inMemoryCandidate._id.toString(),
    tallyCache
  );
  await campaignsCollection<Document>(db).updateOne(
    {
      electionId: election._id,
      candidateId: inMemoryCandidate.characterId,
      status: { $ne: "archived" },
    },
    {
      $set: {
        status: "archived",
        archivedAt: now,
        archivedReason: "withdrawn",
        updatedAt: now,
      },
    }
  );

  inMemoryCandidate.status = "withdrawn";
  inMemoryCandidate.withdrawnAt = now;
  if (inMemoryCandidate.nppId) ctx.nppCandidacies.delete(inMemoryCandidate.nppId.toString());

  return true;
}
