import { withSessionDb } from "@/lib/db/sessionDb";
import { grantReferendum } from "./grantReferendum";
import { nppReferendumDecision } from "./rules/decisions";
import { countriesWithNppDecisionMaker } from "./nppDecisionMaker";
import type { GovernorOfficeState } from "@/lib/db/types/governorOfficeState";
import { getNationalStateId } from "@/lib/policy/nationalStateId";
import { cohortTurnout } from "./rules/cohorts";
import { GG_TURNOUT_MOD_CAP } from "@/lib/constants/referendum";
/**
 * Per-turn driver for the referendum state machine. Advances every active
 * referendum one edge per turn (the PM's grant/decline and the bill votes are
 * handled out-of-band):
 *
 *   granted     → campaigning              (next turn after the PM grants)
 *   campaigning → polling                  (when the campaign window closes)
 *   polling     → actuating | settled      (resolve the public vote)
 *   actuating   → completed | cancelled    (all required consent bills pass / one fails)
 *
 * Runs after `independenceDesireDrift` so a settled No-vote dampens the
 * just-updated desire value. Vote math lives in pure helpers in
 * `@/lib/constants/referendum`.
 */
import type { AnyBulkWriteOperation, Db, Filter, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Referendum, ReferendumStatus } from "@/lib/db/types/referendum";
import type { StateDemographics } from "@/lib/db/types/demographics";
import type { Bill } from "@/lib/db/types/legislation";
import { getReferendumCollection } from "@/lib/db/collections/referendum";
import { applyReferendumOutcome } from "@/lib/referendum/outcome";
import {
  runReferendumActuation,
  cancelReferendum,
} from "@/lib/referendum/transfer/actuateReferendum";
import { resolveReferendumVote } from "@/lib/constants/referendum";
import { announceConsentBillResolved } from "@/lib/referendum/referendumWebhooks";
import { upsertPollPoint } from "@/lib/referendum/pollSnapshot";
import { buildReferendumCohorts, type ReferendumCohort } from "@/lib/referendum/cohortEngine";
import { cohortAffinitiesFor } from "@/lib/constants/referendumCohorts";
import { getBucketProfileForRegion } from "@/lib/demographics/bucketProfile";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { referendumYesShare } from "@/lib/referendum/resolveYesShare";
import { recordWireEvent, type WireInput } from "@/lib/referendum/wire";
import { WIRE_SWING_THRESHOLD } from "@/lib/constants/referendum";
import {
  hostsSovereigntyReferendums,
  independenceCopy,
  sovereigntyMemberRegionIds,
} from "@/lib/referendum/rules/sovereigntyRegions";
import { answerForAutomatedSides } from "@/lib/referendum/automatedExitSides";
import { loadBlocMembers } from "@/lib/referendum/blocMembers";
import { poolCohorts } from "@/lib/referendum/rules/pooledElectorate";
import { resolveWestminsterPolicy } from "@/lib/governorOffice/devolution/rules";
import { billsCollection } from "@/lib/db/repositories/bills";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";

/**
 * Snapshot a region's cohort baseline at campaign open, from the Layer-1
 * bucket profile — the same units the vote engine counts, so a cohort a player
 * campaigns at is a group of voters that exists rather than a projection.
 *
 * Falls back to a single synthetic cohort (so `yesShare == regionDesire`) when
 * a region has no substrate. The `stateDemographics` read stays because it is
 * how the region's country is resolved; the groups on it are no longer used.
 */
async function buildCohortBaseline(
  db: Db,
  regionId: string,
  regionDesire: number,
  peaceAgreement = false
): Promise<ReferendumCohort[]> {
  if (sovereigntyMemberRegionIds(regionId).length === 1)
    return buildMemberCohorts(db, regionId, regionDesire, peaceAgreement);
  // A bloc votes as one electorate built from each member's own voters.
  const members = await loadBlocMembers(db, regionId, regionDesire);
  return poolCohorts(
    await Promise.all(
      members.map(async (member) => ({
        ...member,
        cohorts: await buildMemberCohorts(db, member.regionId, member.desire, peaceAgreement),
      }))
    ),
    regionDesire
  );
}

async function buildMemberCohorts(
  db: Db,
  regionId: string,
  regionDesire: number,
  peaceAgreement: boolean
): Promise<ReferendumCohort[]> {
  const demo = await stateDemographicsCollection(db).findOne({ _id: regionId });
  if (!demo?.countryId) {
    return [{ groupId: "_all", share: 1, turnout: 60, yesLean: regionDesire }];
  }
  const preset = await getGameStatePresetOrDefault(db);
  const profile = getBucketProfileForRegion(demo.countryId, regionId, preset);
  if (!profile) {
    return [{ groupId: "_all", share: 1, turnout: 60, yesLean: regionDesire }];
  }
  const cohorts = buildReferendumCohorts(
    profile,
    regionDesire,
    peaceAgreement ? {} : cohortAffinitiesFor(regionId)
  );
  return cohorts.length > 0
    ? cohorts
    : [{ groupId: "_all", share: 1, turnout: 60, yesLean: regionDesire }];
}

import { SOVEREIGNTY_CRISIS_WINDOW_TURNS } from "@/lib/referendum/rules/sovereigntyCrisis";

const ACTIVE_STATUSES: ReferendumStatus[] = [
  "requested",
  "granted",
  "campaigning",
  "polling",
  "negotiating",
  "actuating",
  "crisis",
];

export interface ReferendumLifecycleResult {
  processed: number;
  transitions: Array<{ referendumId: string; from: string; to: string }>;
  failures?: Array<{ referendumId: string; regionId: string; error: string }>;
}

/**
 * Deterministic [-1, 1] variance from referendum id + turn — avoids
 * `Math.random` so a re-run / resumed turn produces the same result.
 */
function seededVariance(id: string, turn: number): number {
  let h = 2166136261;
  const s = `${id}:${turn}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 0xffffffff) * 2 - 1;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

interface CampaignSnapshot {
  id: ObjectId;
  filter: Filter<Referendum>;
  set: Partial<Referendum>;
  from: ReferendumStatus;
  to?: ReferendumStatus;
  wire: WireInput[];
}

/** Recheck every frozen snapshot and commit the eligible updates in one batch.
 * The transaction retries on concurrent campaign writes, so a newer paid effect
 * is neither overwritten nor reported as our transition. No per-row writes.
 */
async function commitCampaignSnapshots(db: Db, snapshots: CampaignSnapshot[]) {
  if (snapshots.length === 0) return [];
  return withSessionDb(db, async (tx) => {
    const refs = getReferendumCollection(tx);
    const current = await refs
      .find({ $or: snapshots.map((snapshot) => snapshot.filter) }, { projection: { _id: 1 } })
      .toArray();
    const ids = new Set(current.map((ref) => String(ref._id)));
    const eligible = snapshots.filter((snapshot) => ids.has(String(snapshot.id)));
    if (eligible.length === 0) return [];
    const result = await refs.bulkWrite(
      eligible.map((snapshot) => ({
        updateOne: { filter: snapshot.filter, update: { $set: snapshot.set } },
      }))
    );
    if (result.matchedCount !== eligible.length)
      throw new Error("Campaign snapshot batch lost its claim.");
    return eligible;
  });
}

export async function processReferendumLifecycle(
  db: Db,
  currentTurn: number
): Promise<ReferendumLifecycleResult | null> {
  const refs = getReferendumCollection(db);
  const active = await refs.find({ status: { $in: ACTIVE_STATUSES } }).toArray();
  if (active.length === 0) return null;

  // An NPP Prime Minister decides each pending request for its own country.
  const requestCountries = [
    ...new Set(
      active
        .filter((ref) => ref.status === "requested" && hostsSovereigntyReferendums(ref.countryId))
        .map((ref) => ref.countryId)
    ),
  ];
  const [nppDecisionCountries, nationalOffices] = requestCountries.length
    ? await Promise.all([
        countriesWithNppDecisionMaker(db, requestCountries),
        governorOfficeStateCollection(db)
          .find({
            $or: requestCountries.map((countryId) => ({
              countryId,
              stateId: getNationalStateId(countryId),
            })),
          })
          .project<Pick<GovernorOfficeState, "countryId" | "westminsterStances">>({
            _id: 0,
            countryId: 1,
            westminsterStances: 1,
          })
          .toArray(),
      ])
    : [new Set<CountryId>(), []];
  const officeByCountry = new Map(nationalOffices.map((doc) => [doc.countryId, doc]));
  const transitions: ReferendumLifecycleResult["transitions"] = [];
  const failures: NonNullable<ReferendumLifecycleResult["failures"]> = [];
  const statusWrites: AnyBulkWriteOperation<Referendum>[] = [];
  const actuate = async (ref: Referendum, from: string) => {
    try {
      // Each actuation owns a transaction. A failed conversion rolls back its
      // own writes, while unrelated regions can still complete this turn.
      const result = await runReferendumActuation(db, ref, currentTurn);
      if (result.ok) transitions.push({ referendumId: String(ref._id), from, to: "completed" });
      else
        failures.push({
          referendumId: String(ref._id),
          regionId: ref.regionId,
          error: result.error ?? "Conversion did not complete",
        });
    } catch (error) {
      failures.push({
        referendumId: String(ref._id),
        regionId: ref.regionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  const now = new Date();
  const snapshots: CampaignSnapshot[] = [];
  const actuatingBillIds = [
    ...new Map(
      active
        .filter((ref) => ref.status === "actuating")
        .flatMap((ref) => [ref.westminsterBillId, ref.dailBillId])
        .filter((id): id is NonNullable<typeof id> => id != null)
        .map((id) => [id.toString(), id])
    ).values(),
  ];
  const billById = new Map<string, Bill>(
    actuatingBillIds.length > 0
      ? (
          await billsCollection(db)
            .find({ _id: { $in: actuatingBillIds } })
            .toArray()
        ).map((bill) => [bill._id!.toString(), bill])
      : []
  );

  for (const ref of active) {
    const id = String(ref._id);
    const from = ref.status;

    if (ref.status === "requested") {
      if (nppDecisionCountries.has(ref.countryId)) {
        const stances = officeByCountry.get(ref.countryId)?.westminsterStances;
        const policy = resolveWestminsterPolicy(
          sovereigntyMemberRegionIds(ref.regionId)
            .map((member) => stances?.[member]?.policy)
            .find((candidate) => candidate != null) ?? stances?.[ref.regionId]?.policy
        );
        const action = nppReferendumDecision(currentTurn, ref.requestedTurn, policy);
        if (action) {
          const decision = await grantReferendum(db, {
            countryId: ref.countryId,
            referendumId: id,
            isPM: true,
            currentTurn,
            action,
          });
          if (decision.status === 200)
            transitions.push({
              referendumId: id,
              from,
              to: action === "grant" ? "granted" : "declined",
            });
        }
      }
      continue;
    }
    if (ref.status === "granted") {
      // Seed the opening poll point at the campaign's baseline + snapshot the
      // cohort model (anchored to the same baseline desire).
      const openDesire = ref.campaignBaseYesShare ?? ref.yesShare;
      const pollHistory = upsertPollPoint(
        ref.pollHistory,
        ref.campaignOpenTurn ?? currentTurn,
        openDesire
      );
      const cohortBaseline = await buildCohortBaseline(
        db,
        ref.regionId,
        openDesire,
        ref.kind === "peace_agreement"
      );
      snapshots.push({
        id: ref._id!,
        filter: { _id: ref._id, status: ref.status, updatedAt: ref.updatedAt },
        set: { status: "campaigning", pollHistory, cohortBaseline, updatedAt: now },
        from,
        to: "campaigning",
        wire: [
          {
            referendumId: ref._id!,
            countryId: ref.countryId,
            regionId: ref.regionId,
            turn: currentTurn,
            kind: "opened",
            summary: "Campaign opened.",
          },
        ],
      });
      continue;
    }

    if (ref.status === "campaigning") {
      // Live-seed cohorts for a campaign that predates the cohort model.
      if (!ref.cohortBaseline || ref.cohortBaseline.length === 0) {
        ref.cohortBaseline = await buildCohortBaseline(
          db,
          ref.regionId,
          ref.campaignBaseYesShare ?? ref.yesShare,
          ref.kind === "peace_agreement"
        );
      }
      // Canonical Yes share = cohort aggregate (PS folded in), the value the
      // vote will resolve on — never the stale stored scalar.
      const canonical = referendumYesShare(ref);
      // A notable per-turn move (since the previous reading) hits the wire.
      const campaignWire: WireInput[] = [];
      const prevReading = (ref.pollHistory ?? []).at(-1)?.yesShare ?? null;
      if (prevReading != null && Math.abs(canonical - prevReading) >= WIRE_SWING_THRESHOLD) {
        const delta = canonical - prevReading;
        campaignWire.push({
          referendumId: ref._id!,
          countryId: ref.countryId,
          regionId: ref.regionId,
          turn: currentTurn,
          kind: "swing",
          side: delta >= 0 ? "yes" : "no",
          delta: Number(delta.toFixed(2)),
          summary: `Yes ${delta >= 0 ? "surged" : "slipped"} ${delta >= 0 ? "+" : ""}${delta.toFixed(1)}.`,
        });
      }
      // Live-seed an opening poll point for a campaign that predates poll history.
      let pollHistory = ref.pollHistory ?? [];
      if (pollHistory.length === 0) {
        pollHistory = upsertPollPoint(
          pollHistory,
          ref.campaignOpenTurn ?? currentTurn,
          ref.campaignBaseYesShare ?? ref.yesShare
        );
      }
      pollHistory = upsertPollPoint(pollHistory, currentTurn, canonical);

      const closes = ref.campaignCloseTurn != null && currentTurn >= ref.campaignCloseTurn;
      snapshots.push({
        id: ref._id!,
        filter: { _id: ref._id, status: "campaigning", updatedAt: ref.updatedAt },
        set: {
          ...(closes ? { status: "polling" as const } : {}),
          pollHistory,
          cohortBaseline: ref.cohortBaseline,
          yesShare: canonical,
          updatedAt: now,
        },
        from,
        ...(closes ? { to: "polling" as const } : {}),
        wire: campaignWire,
      });
      continue;
    }

    if (ref.status === "polling") {
      // Authoritative Yes share = the cohort aggregate (PS + ground game folded
      // in) — independent of any raced display updates.
      const canonicalYesShare = referendumYesShare(ref);
      const outcome = resolveReferendumVote({
        yesShare: canonicalYesShare,
        varianceRoll: seededVariance(
          id,
          ref.campaignCloseTurn ?? ref.grantedTurn ?? ref.requestedTurn
        ),
      });
      if (ref.cohortBaseline?.length)
        outcome.turnout = cohortTurnout(
          ref.cohortBaseline,
          ref.cohortModifiers ?? [],
          GG_TURNOUT_MOD_CAP
        );
      if (ref.yesThresholdPct != null && ref.yesThresholdPct > 50) {
        outcome.passed = outcome.finalYesShare > ref.yesThresholdPct;
      }
      if (ref.turnoutThresholdPct != null && outcome.turnout < ref.turnoutThresholdPct) {
        outcome.passed = false;
      }
      const counted = await applyReferendumOutcome(db, ref, outcome, currentTurn);
      if (!counted) continue;
      transitions.push({
        referendumId: id,
        from,
        to: outcome.passed
          ? ref.kind === "peace_agreement"
            ? "completed"
            : ref.negotiationEnabled && ref.kind === "independence"
              ? "negotiating"
              : "actuating"
          : "settled",
      });
      continue;
    }

    if (ref.status === "negotiating") {
      const status = await answerForAutomatedSides(db, ref, currentTurn);
      if (status !== "negotiating") {
        transitions.push({ referendumId: id, from, to: status });
        continue;
      }
      if (
        ref.exitNegotiation?.deadlineTurn != null &&
        currentTurn >= ref.exitNegotiation.deadlineTurn
      ) {
        statusWrites.push({
          updateOne: {
            filter: { _id: ref._id, status: "negotiating" },
            update: {
              $set: {
                status: "crisis",
                "exitNegotiation.status": "deadlocked",
                sovereigntyCrisis: {
                  trigger: "negotiation_deadlock",
                  openedTurn: currentTurn,
                  deadlineTurn: currentTurn + SOVEREIGNTY_CRISIS_WINDOW_TURNS,
                  escalationLevel: 45,
                  responses: [],
                },
                updatedAt: now,
              },
            },
          },
        });
        transitions.push({ referendumId: id, from, to: "crisis" });
      }
      continue;
    }

    if (ref.status === "crisis") {
      const status = await answerForAutomatedSides(db, ref, currentTurn);
      if (status !== "crisis") {
        transitions.push({ referendumId: id, from, to: status });
        continue;
      }
      if (
        ref.sovereigntyCrisis?.deadlineTurn != null &&
        currentTurn >= ref.sovereigntyCrisis.deadlineTurn
      ) {
        statusWrites.push({
          updateOne: {
            filter: { _id: ref._id, status: "crisis" },
            update: { $set: { status: "cancelled", updatedAt: now } },
          },
        });
        transitions.push({ referendumId: id, from, to: "cancelled" });
      }
      continue;
    }

    if (ref.status === "actuating") {
      if (ref.westminsterBillId == null) {
        if (await cancelReferendum(db, ref, currentTurn, { cooldown: false }))
          transitions.push({ referendumId: id, from, to: "cancelled" });
        continue;
      }
      // Reunification always gates on Westminster. An Ireland that was already
      // open to players when the referendum passed also gets a Dáil consent
      // bill; a dormant Ireland does not block the UK-side process.
      if (ref.kind === "reunification" && ref.westminsterBillId != null) {
        const westminster = billById.get(ref.westminsterBillId.toString()) ?? null;
        const dail =
          ref.dailBillId != null ? (billById.get(ref.dailBillId.toString()) ?? null) : null;
        const dailRequired = ref.dailBillId != null;
        const billPassed = (b: Bill | null) =>
          b != null && (b.status === "signed" || b.enactedAt != null);
        const billFailed = (b: Bill | null) =>
          b == null || b.status === "failed" || b.status === "withdrawn";

        // Post each consent bill's vote outcome to its parliament's webhook
        // exactly once — Commons → UK, Dáil → IE. "withdrawn" is procedural
        // (our own resolve/block), not a vote outcome, so it is not announced.
        const announce: Partial<
          Pick<typeof ref, "westminsterBillAnnounced" | "dailBillAnnounced">
        > = {};
        const recordConsent = (chamber: "Commons" | "Dáil", passed: boolean) =>
          recordWireEvent(db, {
            referendumId: ref._id!,
            countryId: ref.countryId,
            regionId: ref.regionId,
            turn: currentTurn,
            kind: "consent",
            summary: `The ${chamber} ${passed ? "passed" : "rejected"} the consent bill.`,
          }).catch(() => {});
        if (!ref.westminsterBillAnnounced) {
          if (billPassed(westminster)) {
            await announceConsentBillResolved(ref, "commons", true);
            await recordConsent("Commons", true);
            announce.westminsterBillAnnounced = true;
          } else if (westminster?.status === "failed") {
            await announceConsentBillResolved(ref, "commons", false);
            await recordConsent("Commons", false);
            announce.westminsterBillAnnounced = true;
          }
        }
        if (dailRequired && !ref.dailBillAnnounced) {
          if (billPassed(dail)) {
            await announceConsentBillResolved(ref, "dail", true);
            await recordConsent("Dáil", true);
            announce.dailBillAnnounced = true;
          } else if (dail?.status === "failed") {
            await announceConsentBillResolved(ref, "dail", false);
            await recordConsent("Dáil", false);
            announce.dailBillAnnounced = true;
          }
        }
        if (Object.keys(announce).length > 0) {
          statusWrites.push({
            updateOne: {
              filter: { _id: ref._id },
              update: { $set: { ...announce, updatedAt: now } },
            },
          });
        }

        if (billPassed(westminster) && (!dailRequired || billPassed(dail))) {
          await actuate(ref, from);
        } else if (billFailed(westminster) || (dailRequired && billFailed(dail))) {
          if (await cancelReferendum(db, ref, currentTurn, { cooldown: false }))
            transitions.push({ referendumId: id, from, to: "cancelled" });
        }
      }

      // Independence gates on the SINGLE Westminster consent bill (the UK releases
      // the region as a new sovereign country — there is no admitting parliament).
      // Passed → secede via `secedeRegion`; failed/withdrawn/missing → cancel (no
      // cooldown, the popular vote stands); still voting → wait.
      if (ref.kind === "independence" && ref.westminsterBillId != null) {
        const westminster = billById.get(ref.westminsterBillId.toString()) ?? null;
        const billPassed = (b: Bill | null) =>
          b != null && (b.status === "signed" || b.enactedAt != null);
        const billFailed = (b: Bill | null) =>
          b == null || b.status === "failed" || b.status === "withdrawn";

        if (!ref.westminsterBillAnnounced && (billPassed(westminster) || billFailed(westminster))) {
          const passed = billPassed(westminster);
          // Post the Commons outcome to the UK webhook once. "withdrawn"/missing
          // is procedural (our own resolve/block), not a vote — wire + flag only.
          if (passed || westminster?.status === "failed") {
            await announceConsentBillResolved(ref, "commons", passed);
          }
          await recordWireEvent(db, {
            referendumId: ref._id!,
            countryId: ref.countryId,
            regionId: ref.regionId,
            turn: currentTurn,
            kind: "consent",
            summary: `${capitalize(independenceCopy(ref.regionId, () => undefined).body)} ${passed ? "passed" : "rejected"} the consent bill.`,
          }).catch(() => {});
          statusWrites.push({
            updateOne: {
              filter: { _id: ref._id },
              update: { $set: { westminsterBillAnnounced: true, updatedAt: now } },
            },
          });
        }

        if (billPassed(westminster)) {
          await actuate(ref, from);
        } else if (billFailed(westminster)) {
          if (ref.negotiationEnabled === true) {
            statusWrites.push({
              updateOne: {
                filter: { _id: ref._id, status: "actuating" },
                update: {
                  $set: {
                    status: "crisis",
                    sovereigntyCrisis: {
                      trigger: "consent_bill_rejected",
                      openedTurn: currentTurn,
                      deadlineTurn: currentTurn + SOVEREIGNTY_CRISIS_WINDOW_TURNS,
                      escalationLevel: 40,
                      responses: [],
                    },
                    updatedAt: now,
                  },
                },
              },
            });
            transitions.push({ referendumId: id, from, to: "crisis" });
          } else if (await cancelReferendum(db, ref, currentTurn, { cooldown: false })) {
            transitions.push({ referendumId: id, from, to: "cancelled" });
          }
        }
      }
      continue;
    }
  }

  if (statusWrites.length > 0) {
    await refs.bulkWrite(statusWrites, { ordered: false });
  }
  for (const snapshot of await commitCampaignSnapshots(db, snapshots)) {
    if (snapshot.to)
      transitions.push({ referendumId: String(snapshot.id), from: snapshot.from, to: snapshot.to });
    for (const event of snapshot.wire) await recordWireEvent(db, event).catch(() => {});
  }
  return { processed: transitions.length, transitions, ...(failures.length ? { failures } : {}) };
}
