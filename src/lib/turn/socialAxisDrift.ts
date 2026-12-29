import { clamp } from "@/lib/numeric/rules";
import type { Db } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { getFullSimulationCountryIds } from "@/lib/country/countryTier";
import { getCountryState, primeCountryStates, updateCountryState } from "@/lib/countryState";
import { getNationalStateId } from "@/lib/policy/nationalStateId";
import { logger } from "../observability/logger";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";

/**
 * Per-law EMA pull toward the enacted option's social stance. 0.05 moves a
 * country ~0.25 for a single max-distance law, so ~15-20 aligned social laws
 * traverse the axis - slow enough that the position reflects a sustained
 * legislative posture, not a single bill. First-pass balance constant (P6b).
 */
export const SOCIAL_AXIS_DRIFT_RATE = 0.05;

/** Net per-turn cap so a same-turn bill barrage can't lurch the axis. */
export const SOCIAL_AXIS_MAX_DRIFT_PER_TURN = 0.5;

const AXIS_MIN = -5;
const AXIS_MAX = 5;

export interface SocialAxisDriftResult {
  countriesProcessed: number;
  lawsCounted: number;
}

interface NationalPolicyRow {
  stateId: string;
  legislationTypeId: string;
  social?: number;
}

interface LegislationTypeOptionsRow {
  _id: string;
  policyOptions?: Array<{ social?: number }>;
}

/**
 * Drift each country's social-axis position (-5 libertarian ... +5
 * authoritarian) toward the social stance of national laws enacted since the
 * stored watermark. A law qualifies only when its legislation type's option
 * set is socially differentiated (some option has a non-zero `social` score):
 * economic-only and all-zero option sets must not drag the axis, but a
 * centrist option of a genuinely social law DOES moderate it. The position
 * always writes, so the field self-heals onto older countryState docs.
 *
 * Sequential turn phase: reads statePolicies rows written earlier this turn,
 * so it must run after bill enactment.
 *
 * `enactmentTurn` is `gameState.currentTurn`, which the turn system advances
 * only AFTER all phases run. Passing `newTurn` would off-by-one every
 * enactment.
 */
export async function processSocialAxisDrift(
  db: Db,
  enactmentTurn: number
): Promise<SocialAxisDriftResult> {
  let countriesProcessed = 0;
  let lawsCounted = 0;

  // Countries are independent (own state doc, own policies); prime states and
  // batch policy and legislation type reads across the full-simulation roster.
  const registered = await getFullSimulationCountryIds(db);
  if (registered.length === 0) return { countriesProcessed: 0, lawsCounted: 0 };

  await primeCountryStates(db, registered);
  const loadedStates = await Promise.all(
    registered.map(async (countryId) => {
      try {
        const cfg = COUNTRY_CONFIGS[countryId];
        const state = await getCountryState(db, countryId);
        return {
          countryId,
          stateId: getNationalStateId(countryId),
          position: state.socialAxisPosition ?? cfg.socialAxisBaseline ?? 0,
          // First run starts at the previous turn so laws enacted in THIS turn's
          // bill phases (stamped enactedTurn = enactmentTurn) are counted once.
          watermark: state.socialAxisDriftTurn ?? enactmentTurn - 1,
        };
      } catch (err) {
        logger.error("socialAxisDrift", `skipped ${countryId}`, err);
        return null;
      }
    })
  );
  const activeCountries = loadedStates.filter(
    (row): row is NonNullable<typeof row> => row !== null
  );
  if (activeCountries.length === 0) return { countriesProcessed: 0, lawsCounted: 0 };

  const policyRows = await statePoliciesCollection<NationalPolicyRow>(db)
    .find({
      $or: activeCountries.map((entry) => ({
        stateId: entry.stateId,
        enactedTurn: { $gt: entry.watermark, $lte: enactmentTurn },
      })),
    })
    .project<NationalPolicyRow>({ stateId: 1, legislationTypeId: 1, social: 1 })
    .toArray();

  const rowsByStateId = new Map<string, NationalPolicyRow[]>();
  const allTypeIds = new Set<string>();
  for (const row of policyRows) {
    const group = rowsByStateId.get(row.stateId) ?? [];
    group.push(row);
    rowsByStateId.set(row.stateId, group);
    allTypeIds.add(row.legislationTypeId);
  }

  let sociallyDifferentiated = new Set<string>();
  if (allTypeIds.size > 0) {
    const types = await legislationTypesCollection<LegislationTypeOptionsRow>(db)
      .find({ _id: { $in: [...allTypeIds] } })
      .project<LegislationTypeOptionsRow>({ policyOptions: 1 })
      .toArray();
    sociallyDifferentiated = new Set(
      types
        .filter((t) => (t.policyOptions ?? []).some((o) => (o.social ?? 0) !== 0))
        .map((t) => String(t._id))
    );
  }

  await Promise.all(
    activeCountries.map(async ({ countryId, stateId, position }) => {
      try {
        const rows = rowsByStateId.get(stateId) ?? [];
        let delta = 0;
        let counted = 0;
        for (const row of rows) {
          if (!sociallyDifferentiated.has(row.legislationTypeId)) continue;
          delta += SOCIAL_AXIS_DRIFT_RATE * ((row.social ?? 0) - position);
          counted++;
        }

        delta = clamp(delta, -SOCIAL_AXIS_MAX_DRIFT_PER_TURN, SOCIAL_AXIS_MAX_DRIFT_PER_TURN);
        const next = clamp(position + delta, AXIS_MIN, AXIS_MAX);

        await updateCountryState(db, countryId, {
          socialAxisPosition: Math.round(next * 100) / 100,
          socialAxisDriftTurn: enactmentTurn,
        });
        countriesProcessed++;
        lawsCounted += counted;
      } catch (err) {
        logger.error("socialAxisDrift", `skipped ${countryId}`, err);
      }
    })
  );

  return { countriesProcessed, lawsCounted };
}
