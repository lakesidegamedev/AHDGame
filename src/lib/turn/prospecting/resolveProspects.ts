import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { afterCommit } from "@/lib/db/sessionDb";
import { logger } from "@/lib/observability/logger";
import { ObjectId, type Db, type AnyBulkWriteOperation } from "mongodb";
import { COMMODITY_LABELS } from "@/lib/constants/commodities";
import { getStateDisplayName } from "@/lib/commodity-map/commodityRegionMappings";
import type { ProspectingSurvey } from "@/lib/db/types/prospectingSurvey";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import type { Corporation } from "@/lib/db/types/corporation";
import type { NotificationInput } from "@/lib/notifications";
import { createNotifications } from "@/lib/notifications";
import { getProspectingSurveysCollection } from "@/lib/db/collections/prospectingSurveys";
import { getStateResourceCapacityCollection } from "@/lib/db/collections/stateResourceCapacity";
import { getExtractionContractsCollection } from "@/lib/db/collections/extractionContracts";
import type { GovernmentTender } from "@/lib/governmentContracts/types";
import type { ExtractionContract } from "@/lib/db/types/extractionContract";
import { makeSeededRng } from "@/lib/events/substrate/rng";
import {
  PROSPECT_GOVT_SUCCESS_CHANCE,
  PROSPECT_GOVT_RD_MULT,
  PROSPECT_YIELD_MIN,
  PROSPECT_YIELD_MAX,
  PROSPECT_MAX_GAIN_FRACTION,
  prospectCorpSuccessChance,
  prospectEraScaling,
  prospectCorpRdMult,
  GOVT_CONTRACT_MAX_TOTAL_SHARE,
  PROSPECT_FINDER_RIGHTS_TERM_TURNS,
  PROSPECT_FINDER_RIGHTS_GRANTOR,
} from "@/lib/constants/prospecting";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { governmentTendersCollection } from "@/lib/db/repositories/governmentTenders";
import { computeProspectCapacityGain } from "@/lib/extraction/rules/extractionRebalance";
import {
  getSeededStateResources,
  loadSlidingDepositRuntimeInputs,
} from "@/lib/extraction/slidingDepositContext";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";

export interface ResolveProspectsResult {
  surveysResolved: number;
  succeeded: number;
  failed: number;
  totalCapacityAdded: number;
  finderRightsGranted: number;
}

/** Below this a finder's-rights contract is not worth a row. */
const MIN_FINDER_SHARE = 0.001;

/** Factory that turns a seed string into a deterministic [0,1) stream. */
type RngFactory = (seed: string) => () => number;

/*
 * Resolve every active prospecting survey whose `completesTurn <= turn`.
 *
 * Determinism: each survey draws from its own seeded stream keyed on the
 * survey id + turn, so resolution order and neighbouring surveys never affect
 * the outcome (replay-safe; Math.random is banned in turn paths). Tests inject
 * `rngFactory` to force a success/failure.
 *
 * Success grows the state's per-resource capacity by
 * currentCap x uniform(0.03,0.08) x rdMult, hard-capped at 20% of current
 * capacity. Capacity docs are NEVER created here: if the cap doc or resource
 * entry is missing or 0, the survey resolves but adds nothing (fail-safe),
 * matching the rdInnovation convention.
 *
 * Emits notifications only; survey cost was charged at launch.
 */
export async function resolveProspects(
  db: Db,
  turn: number,
  now: Date,
  rngFactory: RngFactory = makeSeededRng,
  /**
   * Live in-game year. Scales success and yield in opposite directions — see
   * `prospectEraScaling`. Omitted/null (era clock off) = neutral, so an existing
   * world resolves exactly as before.
   */
  year: number | null = null,
  options?: { extractionRebalanceShare?: number }
): Promise<ResolveProspectsResult> {
  return withTurnValueSettlement(db, "prospecting-resolution", turn, async (db) => {
    const era = prospectEraScaling(year);
    const rebalanceShare = options?.extractionRebalanceShare ?? 0;
    const surveysCol = await getProspectingSurveysCollection(db);
    const dueSurveys = await surveysCol
      .find({ status: "active", completesTurn: { $lte: turn } })
      .toArray();

    const result: ResolveProspectsResult = {
      surveysResolved: 0,
      succeeded: 0,
      failed: 0,
      totalCapacityAdded: 0,
      finderRightsGranted: 0,
    };
    if (dueSurveys.length === 0) return result;

    // Load capacity docs for the involved states (keyed by stateId|countryId).
    const capCol = await getStateResourceCapacityCollection(db);
    const stateIds = [...new Set(dueSurveys.map((s) => s.stateId))];
    const capDocs = await capCol.find({ stateId: { $in: stateIds } }).toArray();
    const capByKey = new Map<string, StateResourceCapacity>();
    for (const doc of capDocs) capByKey.set(`${doc.stateId}|${doc.countryId}`, doc);

    // Load corp docs (corp survey notifications go to the CEO's user, like
    // rdInnovation) — the launcher may have since changed.
    const corpIds = dueSurveys
      .filter((s) => s.initiatorType === "corporation" && s.corporationId)
      .map((s) => s.corporationId as ObjectId);
    const corpById = new Map<string, Corporation>();
    if (corpIds.length > 0) {
      const corps = await corporationsCollection(db)
        .find({ _id: { $in: corpIds } }, { projection: { userId: 1, name: 1 } })
        .toArray();
      for (const c of corps) corpById.set(c._id.toString(), c);
    }

    // stateId|countryId → resource → accumulated $inc (stack multiple wins in the
    // same state before writing to avoid $inc op collisions).
    const slidingPreset = rebalanceShare > 0 ? await loadWorldPreset(db).catch(() => "") : "";
    const slidingRuntime =
      rebalanceShare > 0
        ? await loadSlidingDepositRuntimeInputs(db, slidingPreset).catch(() => null)
        : null;
    const capIncByKey = new Map<string, Record<string, number>>();
    const surveyBulk: AnyBulkWriteOperation<ProspectingSurvey>[] = [];
    const notifications: NotificationInput[] = [];
    const finderGrants: Array<{
      survey: ProspectingSurvey;
      gained: number;
      notification?: NotificationInput;
    }> = [];

    for (const survey of dueSurveys) {
      const rng = rngFactory(`prospect:${survey._id.toString()}:${turn}`);
      const isCorp = survey.initiatorType === "corporation";
      const rdScore = survey.rdScoreAtStart ?? 0;
      const baseChance = isCorp ? prospectCorpSuccessChance(rdScore) : PROSPECT_GOVT_SUCCESS_CHANCE;
      // Clamped: an era multiplier must never make a survey a certainty or an
      // impossibility, whatever the anchors are later tuned to.
      const chance = Math.max(0.01, Math.min(0.99, baseChance * era.success));
      const success = rng() < chance;

      let capacityGained = 0;
      let displayCapacityGained = 0;
      if (success) {
        const key = `${survey.stateId}|${survey.countryId}`;
        const currentCap = capByKey.get(key)?.resources?.[survey.resource] ?? 0;
        if (currentCap > 0) {
          const yieldRoll = rng();
          const rdMult = isCorp ? prospectCorpRdMult(rdScore) : PROSPECT_GOVT_RD_MULT;
          if (rebalanceShare > 0) {
            const seededResources = getSeededStateResources(
              survey.countryId,
              survey.stateId,
              slidingPreset
            );
            const seededCap = seededResources?.[survey.resource] ?? currentCap;
            const gain = computeProspectCapacityGain({
              storedCapacity: currentCap,
              seededCapacity: seededCap,
              resource: survey.resource,
              rdMult,
              eraYield: era.yield,
              yieldRoll,
              rebalanceShare,
              econScale: slidingRuntime?.econScaleByCountry.get(survey.countryId) ?? 0,
              marketHeatMultiplier: slidingRuntime?.marketHeatByResource[survey.resource],
            });
            capacityGained = gain.storedGain;
            displayCapacityGained = gain.effectiveGain;
          } else {
            const yieldFraction =
              (PROSPECT_YIELD_MIN + yieldRoll * (PROSPECT_YIELD_MAX - PROSPECT_YIELD_MIN)) *
              era.yield;
            const rawGain = currentCap * yieldFraction * rdMult;
            const maxGain = currentCap * PROSPECT_MAX_GAIN_FRACTION * era.yield;
            capacityGained = Math.round(Math.min(rawGain, maxGain));
            displayCapacityGained = capacityGained;
          }
        }
        if (capacityGained > 0) {
          const inc = capIncByKey.get(key) ?? {};
          inc[`resources.${survey.resource}`] =
            (inc[`resources.${survey.resource}`] ?? 0) + capacityGained;
          capIncByKey.set(key, inc);
        }
      }

      surveyBulk.push({
        updateOne: {
          filter: { _id: survey._id, status: "active" },
          update: {
            $set: {
              status: success ? "succeeded" : "failed",
              capacityGained,
              resolvedTurn: turn,
              updatedAt: now,
            },
          },
        },
      });

      result.surveysResolved += 1;
      if (success) {
        result.succeeded += 1;
        result.totalCapacityAdded += capacityGained;
      } else {
        result.failed += 1;
      }

      const recipient = resolveRecipientUserId(survey, corpById);
      const notification = recipient
        ? buildNotification(survey, success, displayCapacityGained, recipient)
        : undefined;
      if (notification) notifications.push(notification);
      if (isCorp && survey.corporationId && capacityGained > 0) {
        finderGrants.push({ survey, gained: capacityGained, notification });
      }
    }

    // Survey closure, capacity and finder rights share the completion proof.
    if (surveyBulk.length > 0) await surveysCol.bulkWrite(surveyBulk);

    // Apply capacity growth (one updateOne per state with all resource $incs).
    const capBulk: AnyBulkWriteOperation<StateResourceCapacity>[] = [];
    for (const [key, inc] of capIncByKey) {
      const [stateId, countryId] = key.split("|");
      capBulk.push({
        updateOne: {
          filter: { stateId, countryId: countryId as StateResourceCapacity["countryId"] },
          update: { $inc: inc, $set: { updatedAt: now } },
        },
      });
    }
    if (capBulk.length > 0) await capCol.bulkWrite(capBulk);
    result.finderRightsGranted = await grantFinderRights(
      db,
      turn,
      now,
      finderGrants,
      capByKey,
      capIncByKey
    );
    if (notifications.length > 0)
      await afterCommit(db, async () => {
        try {
          await createNotifications(notifications);
        } catch (error) {
          logger.error("prospecting", "Prospecting notifications failed", error);
        }
      });

    return result;
  });
}

/**
 * Finder's rights: the corp that found the deposit gets a royalty-free contract
 * over what it found, sized against the state's capacity after every win this
 * turn and capped by the contract headroom. Grants in the same pass count
 * against each other so stacked wins never overshoot the cap.
 */
async function grantFinderRights(
  db: Db,
  turn: number,
  now: Date,
  grants: Array<{
    survey: ProspectingSurvey;
    gained: number;
    notification?: NotificationInput;
  }>,
  capByKey: Map<string, StateResourceCapacity>,
  capIncByKey: Map<string, Record<string, number>>
): Promise<number> {
  if (grants.length === 0) return 0;
  // Contracted share per state|country|resource, read once for every state
  // involved: the same sum computeContractedShare takes (open contracts plus
  // unlinked extraction tender reservations).
  const stateIds = [...new Set(grants.map((g) => g.survey.stateId))];
  const contracts = await getExtractionContractsCollection(db);
  const [existing, tenders] = await Promise.all([
    contracts
      .find(
        { stateId: { $in: stateIds }, revokedTurn: { $exists: false } },
        { projection: { stateId: 1, countryId: 1, resource: 1, share: 1, tenderId: 1 } }
      )
      .toArray(),
    governmentTendersCollection<GovernmentTender>(db)
      .find(
        {
          "terms.type": "extraction",
          "terms.stateId": { $in: stateIds },
          status: { $in: ["publishing", "open", "awarding"] },
        },
        { projection: { _id: 1, countryId: 1, terms: 1 } }
      )
      .toArray(),
  ]);
  const used = new Map<string, number>();
  const add = (key: string, share: number) => used.set(key, (used.get(key) ?? 0) + share);
  const linked = new Set(existing.map((c) => c.tenderId).filter(Boolean));
  for (const c of existing) add(`${c.stateId}|${c.countryId}|${c.resource}`, c.share ?? 0);
  for (const t of tenders) {
    if (t.terms.type !== "extraction" || linked.has(t._id)) continue;
    add(`${t.terms.stateId}|${t.countryId}|${t.terms.resource}`, t.terms.share);
  }

  const inserts: Array<Omit<ExtractionContract, "_id">> = [];
  for (const { survey, gained, notification } of grants) {
    const key = `${survey.stateId}|${survey.countryId}`;
    const newCap =
      (capByKey.get(key)?.resources?.[survey.resource] ?? 0) +
      (capIncByKey.get(key)?.[`resources.${survey.resource}`] ?? 0);
    if (newCap <= 0) continue;
    const resourceKey = `${key}|${survey.resource}`;
    const headroom = Math.max(0, GOVT_CONTRACT_MAX_TOTAL_SHARE - (used.get(resourceKey) ?? 0));
    const share = Math.min(gained / newCap, headroom);
    if (share < MIN_FINDER_SHARE) continue;
    inserts.push({
      stateId: survey.stateId,
      countryId: survey.countryId,
      corporationId: survey.corporationId as ObjectId,
      resource: survey.resource,
      share,
      grantedTurn: turn,
      grantedBy: PROSPECT_FINDER_RIGHTS_GRANTOR,
      grantedByLevel: "state",
      status: "active",
      royaltyRatePerTurn: 0,
      termTurns: PROSPECT_FINDER_RIGHTS_TERM_TURNS,
      activatedTurn: turn,
      expiresTurn: turn + PROSPECT_FINDER_RIGHTS_TERM_TURNS,
      missedPayments: 0,
      updatedAt: now,
    });
    // Grants in this pass count against each other.
    add(resourceKey, share);
    if (notification) {
      notification.message += ` Your company holds the rights to ${(share * 100).toFixed(1)}% of this state's ${survey.resource} capacity, royalty free, for ${PROSPECT_FINDER_RIGHTS_TERM_TURNS} turns.`;
      notification.metadata = { ...notification.metadata, finderRightsShare: share };
    }
  }
  if (inserts.length > 0) await contracts.insertMany(inserts as ExtractionContract[]);
  return inserts.length;
}

function resolveRecipientUserId(
  survey: ProspectingSurvey,
  corpById: Map<string, Corporation>
): ObjectId | null {
  if (survey.initiatorType === "corporation" && survey.corporationId) {
    const corp = corpById.get(survey.corporationId.toString());
    if (corp?.userId) return corp.userId;
  }
  if (survey.initiatorUserId && ObjectId.isValid(survey.initiatorUserId)) {
    return new ObjectId(survey.initiatorUserId);
  }
  return null;
}

function buildNotification(
  survey: ProspectingSurvey,
  success: boolean,
  capacityGained: number,
  userId: ObjectId
): NotificationInput {
  const metadata = {
    surveyId: survey._id.toString(),
    stateId: survey.stateId,
    countryId: survey.countryId,
    resource: survey.resource,
    initiatorType: survey.initiatorType,
    capacityGained,
  };
  if (success) {
    return {
      userId,
      type: "prospect_succeeded",
      title: "Geological Survey Succeeded",
      message: `The ${COMMODITY_LABELS[survey.resource] ?? survey.resource} survey in ${getStateDisplayName(survey.countryId, survey.stateId)} struck new deposits, adding ${capacityGained.toLocaleString()} units per day of extractable capacity.`,
      metadata,
    };
  }
  return {
    userId,
    type: "prospect_failed",
    title: "Geological Survey Failed",
    message: `The ${COMMODITY_LABELS[survey.resource] ?? survey.resource} survey in ${getStateDisplayName(survey.countryId, survey.stateId)} came up dry. No new capacity was found.`,
    metadata,
  };
}
