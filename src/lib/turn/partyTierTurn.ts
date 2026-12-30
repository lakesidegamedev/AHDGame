import type { AnyBulkWriteOperation, Db, UpdateFilter } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { PoliticalParty } from "@/lib/db/types";
import { nationalCapForCountry } from "@/lib/politicalStrength/strengthConstants";
import {
  UK_TIER_GRADUATION_REGION_FRACTION,
  resolvePartyPsCap,
  resolveTierTransition,
  updateEarnedRegions,
} from "@/lib/parties/partyTier";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * Recomputes each party's Major/Minor tier, earned-region set, demotion-warning
 * countdown, and PS cap from per-region Org, then clamps stored PS to the cap.
 *
 * Must run AFTER `partyOrgTurn` (Org settled) and BEFORE
 * `partyActionGeneration` (which generates PS up to the tier-derived cap).
 * On a cap DECREASE the clamp is intentionally destructive per locked design.
 */
export interface PartyTierTurnResult {
  partiesScanned: number;
  partiesUpdated: number;
  promoted: number;
  demoted: number;
  warningsStarted: number;
  warningsCleared: number;
  psClampedDown: number;
}

function sameRegionSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((v, i) => v === sortedB[i]);
}

export async function processPartyTierTurn(
  currentTurn: number,
  now: Date,
  dbOverride?: Db
): Promise<PartyTierTurnResult> {
  const db = dbOverride ?? (await getDb());
  const result: PartyTierTurnResult = {
    partiesScanned: 0,
    partiesUpdated: 0,
    promoted: 0,
    demoted: 0,
    warningsStarted: 0,
    warningsCleared: 0,
    psClampedDown: 0,
  };

  const [parties, orgRows, gameState, stateRows] = await Promise.all([
    politicalPartiesCollection(db).find({}).toArray(),
    statePartyOrgCollection(db).find({}).toArray(),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { preset: 1, startingYear: 1 } }
    ),
    statesCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1 } })
      .toArray(),
  ]);
  // Preset drives the per-era seed tier for parties whose `tier` is still unset
  // (e.g. right after a deploy, before the heal runs) — so a regional default
  // like SNP seeds Minor rather than the `default→major` read-time fallback.
  const preset =
    gameState?.preset ?? (gameState?.startingYear === 1991 ? "1991-default" : "2019-default");

  // Tier thresholds use the regions actually seeded in this world rather than
  // a fixed per-country table: a collapsed or partial world (e.g. A World
  // Divided's single-region countries) would otherwise measure against far
  // more regions than exist, making graduation unreachable and any demotion
  // warning permanent.
  const regionCountByCountry = new Map<string, number>();
  for (const state of stateRows) {
    regionCountByCountry.set(state.countryId, (regionCountByCountry.get(state.countryId) ?? 0) + 1);
  }

  // Index this-party Org% by region, keyed `${countryId}:${partyId}`.
  const orgByPartyKey = new Map<string, Map<string, number>>();
  for (const r of orgRows) {
    const key = `${r.countryId}:${r.partyId}`;
    let m = orgByPartyKey.get(key);
    if (!m) {
      m = new Map<string, number>();
      orgByPartyKey.set(key, m);
    }
    m.set(r.stateId, r.organization ?? 0);
  }

  const ops: AnyBulkWriteOperation<PoliticalParty>[] = [];

  for (const party of parties) {
    result.partiesScanned++;
    const regionCount = regionCountByCountry.get(party.countryId) ?? 0;
    if (regionCount <= 0) {
      // No seeded regions to measure against (unseeded or beta-only country):
      // there are no regions for Org to fall below, so clear any stale warning.
      if (party.majorDemotionWarning) {
        ops.push({
          updateOne: {
            filter: { _id: party._id },
            update: {
              $set: { updatedAt: now },
              $unset: { majorDemotionWarning: "" },
            } as UpdateFilter<PoliticalParty>,
          },
        });
        result.partiesUpdated++;
        result.warningsCleared++;
      }
      continue;
    }

    const orgByRegion =
      orgByPartyKey.get(`${party.countryId}:${String(party.sequentialId)}`) ??
      new Map<string, number>();

    // Use the stored tier when present; otherwise seed from the per-era proposal
    // (NOT the `default→major` fallback) so unset regional defaults seed Minor.
    const prevTier =
      party.tier === "major" || party.tier === "minor"
        ? party.tier
        : resolveSeedPartyTier(party, preset);
    const prevEarned = party.psCapEarnedRegions ?? [];
    const earned = updateEarnedRegions(prevEarned, orgByRegion);

    const transition = resolveTierTransition({
      currentTier: prevTier,
      orgByRegion,
      regionCount,
      warningStartedTurn: party.majorDemotionWarning?.startedTurn ?? null,
      // The rule subtracts stored turn numbers, so a four-turn slot advances
      // the warning by four without a separate counter write.
      currentTurn,
      // Three of the UK's twelve regions makes the threshold usable for
      // parties with a strong nation-wide base without changing other countries.
      graduationRegionFraction: countryHasFeature("ukTurn", party.countryId)
        ? UK_TIER_GRADUATION_REGION_FRACTION
        : undefined,
      // One-party-state ruling parties are pinned Major (never demoted).
      exemptFromDemotion: party.regimeStatus === "ruling",
    });

    const cap = resolvePartyPsCap(
      transition.tier,
      earned.length,
      nationalCapForCountry(party.countryId)
    );
    const currentPS = party.politicalStrength ?? 0;
    const clampedPS = Math.min(currentPS, cap);

    const set: Record<string, unknown> = {};
    const unset: Record<string, unknown> = {};
    let changed = false;

    if (party.tier !== transition.tier) {
      set.tier = transition.tier;
      changed = true;
    }
    if (!sameRegionSet(prevEarned, earned)) {
      set.psCapEarnedRegions = earned;
      changed = true;
    }
    const prevWarn = party.majorDemotionWarning?.startedTurn ?? null;
    if (transition.warningStartedTurn !== prevWarn) {
      if (transition.warningStartedTurn == null) {
        unset.majorDemotionWarning = "";
      } else {
        set.majorDemotionWarning = { startedTurn: transition.warningStartedTurn };
      }
      changed = true;
    }
    if (clampedPS < currentPS) {
      changed = true;
      result.psClampedDown++;
    }

    if (!changed) continue;

    set.updatedAt = now;
    const update: {
      $set: Record<string, unknown>;
      $unset?: Record<string, unknown>;
      $min?: Record<string, number>;
    } = {
      $set: set,
    };
    if (Object.keys(unset).length > 0) update.$unset = unset;
    if (clampedPS < currentPS) update.$min = { politicalStrength: cap };
    ops.push({
      updateOne: { filter: { _id: party._id }, update: update as UpdateFilter<PoliticalParty> },
    });
    result.partiesUpdated++;
    if (transition.reason === "graduated") result.promoted++;
    if (transition.reason === "demoted") result.demoted++;
    if (transition.reason === "warning-started") result.warningsStarted++;
    if (transition.reason === "warning-cleared") result.warningsCleared++;
  }

  if (ops.length > 0) {
    await politicalPartiesCollection(db).bulkWrite(ops);
  }
  return result;
}
