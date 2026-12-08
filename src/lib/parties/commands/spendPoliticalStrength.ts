import { boundSession } from "@/lib/db/sessionDb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { PartyPoliticalStrengthLedgerRow } from "@/lib/db/types/partyPoliticalStrengthLedger";
import type { CountryId } from "@/lib/constants/countries";
import {
  PRESSURE_LADDER_INCREMENT,
  PRESSURE_LADDER_MAX_VALUE,
  effectivePsCost,
} from "@/lib/turn/politicalStrength/strengthConstants";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { partyStrengthPressureCollection } from "@/lib/db/repositories/partyStrengthPressure";
import { partyPoliticalStrengthLedgerCollection } from "@/lib/db/repositories/partyPoliticalStrengthLedger";

/**
 * Shared command that debits Political Strength for a party action and
 * escalates the per-geography pressure ladder.
 *
 * Used by every player API route that consumes PS (Build Org,
 * Influence actions, Recruitment, etc.). Centralizing the math
 * here ensures:
 *  - the pressure ladder is applied consistently across actions
 *  - the `partyPoliticalStrengthLedger` audit trail captures every spend
 *  - the per-geography pressure tracking ("Arizona spend doesn't raise
 *    California cost") is enforced
 *
 * Geography rules:
 *  - State-scope spends (`scope: "state"`) MUST set `stateId`. Pressure
 *    is tracked per-(party, state) on the state-party row.
 *  - National-scope spends with a target state (`scope: "national-targeted"`)
 *    set `stateId` AND mutate the national party's PS pool, but escalate
 *    pressure on the per-(national-party, state) ladder. This matches
 *    the locked assumption "national PS pressure is tracked per state".
 *  - Pure national-scope spends (`scope: "national"`) — none defined for
 *    Phase 3, but the slot exists for future. Pressure on a sentinel
 *    "all-national" geography.
 *
 * PS, geography pressure and its ledger settle together. The conditional
 * balance debit rejects an overdraw; a retried transaction reloads pressure.
 *
 * Returns the spend outcome including the effective cost paid (after
 * pressure escalation) so callers can show players what they paid.
 */

export type SpendScope = "state" | "national-targeted" | "national";

export interface SpendPoliticalStrengthInput {
  countryId: CountryId;
  /** Party's `sequentialId`-string identifier. */
  partyId: string;
  scope: SpendScope;
  /** Required for `state` and `national-targeted`. Sentinel `"__national__"` for pure national. */
  stateId: string;
  /** Require the state chair to remain in office when the state balance is debited. */
  stateChairId?: ObjectId;
  /** Require elected state-party offices to remain vacant at the debit. */
  requireVacantStateOffices?: boolean;
  /** Base PS cost before pressure escalation. */
  baseCost: number;
  /** Action key for ledger (`build-org`, `influence:endorse`, etc.). */
  action: string;
  /** Now timestamp for ledger / pressure update. */
  now: Date;
  /** Current game turn (for ledger). */
  turn: number;
}

export type SpendPoliticalStrengthResult =
  | {
      ok: true;
      effectiveCost: number;
      newPoliticalStrength: number;
      newPressure: number;
      statePartyOrgId?: string;
    }
  | {
      ok: false;
      reason: "insufficient-ps" | "missing-row" | "invalid-scope" | "vacancy-changed";
      effectiveCost: number;
      currentPoliticalStrength: number;
    };

/** Sentinel geography key for pure-national spends (no state in scope). */
export const NATIONAL_GEOGRAPHY_SENTINEL = "__national__" as const;

export async function spendPoliticalStrength(
  input: SpendPoliticalStrengthInput,
  injectedDb?: Db
): Promise<SpendPoliticalStrengthResult> {
  const db = injectedDb ?? (await getDb());
  if (boundSession(db)) return applyPoliticalStrengthSpend(db, input);
  return withAtomicResult(db, (db) => applyPoliticalStrengthSpend(db, input));
}

async function applyPoliticalStrengthSpend(
  db: Db,
  input: SpendPoliticalStrengthInput
): Promise<SpendPoliticalStrengthResult> {
  if (
    ((input.scope === "state" || input.scope === "national-targeted") && !input.stateId) ||
    ((input.stateChairId != null || input.requireVacantStateOffices) && input.scope !== "state") ||
    (input.stateChairId != null && input.requireVacantStateOffices)
  ) {
    return {
      ok: false,
      reason: "invalid-scope",
      effectiveCost: input.baseCost,
      currentPoliticalStrength: 0,
    };
  }

  // Resolve the pressure-track key. Per-geography for state and
  // national-targeted; sentinel for pure national.
  const pressureStateId = input.scope === "national" ? NATIONAL_GEOGRAPHY_SENTINEL : input.stateId;
  const pressureRowId = `${input.countryId}_${input.partyId}_${pressureStateId}`;

  // Read current pressure (one extra read; tolerable for action paths).
  const pressureCol = partyStrengthPressureCollection(db);
  const existingPressure = await pressureCol.findOne({ _id: pressureRowId });
  const currentPressure = existingPressure?.value ?? 0;
  const cost = effectivePsCost(input.baseCost, currentPressure);

  // Atomic PS debit. State scope writes to statePartyOrg; national /
  // national-targeted scope writes to politicalParties.
  let updatedPS: number | null = null;
  let currentPS = 0;
  let statePartyOrgId: string | undefined;
  if (input.scope === "state") {
    const spoCol = statePartyOrgCollection(db);
    const spoFilter = {
      countryId: input.countryId,
      partyId: input.partyId,
      stateId: input.stateId,
      ...(input.stateChairId ? { chairId: input.stateChairId } : {}),
      ...(input.requireVacantStateOffices
        ? { chairId: null, viceChairId: null, treasurerId: null }
        : {}),
      politicalStrength: { $gte: cost },
    };
    const updated = await spoCol.findOneAndUpdate(
      spoFilter,
      { $inc: { politicalStrength: -cost }, $set: { updatedAt: input.now } },
      { returnDocument: "after" }
    );
    if (!updated) {
      const existing = await spoCol.findOne({
        countryId: input.countryId,
        partyId: input.partyId,
        stateId: input.stateId,
      });
      if (!existing) {
        return {
          ok: false,
          reason: "missing-row",
          effectiveCost: cost,
          currentPoliticalStrength: 0,
        };
      }
      if (
        input.requireVacantStateOffices &&
        (existing.chairId || existing.viceChairId || existing.treasurerId)
      ) {
        return {
          ok: false,
          reason: "vacancy-changed",
          effectiveCost: cost,
          currentPoliticalStrength: existing.politicalStrength ?? 0,
        };
      }
      return {
        ok: false,
        reason: "insufficient-ps",
        effectiveCost: cost,
        currentPoliticalStrength: existing.politicalStrength ?? 0,
      };
    }
    updatedPS = updated.politicalStrength;
    statePartyOrgId = updated._id;
    currentPS = updatedPS;
  } else {
    const partyCol = politicalPartiesCollection(db);
    const partyFilter = {
      countryId: input.countryId,
      sequentialId: Number(input.partyId),
      politicalStrength: { $gte: cost },
    };
    const updated = await partyCol.findOneAndUpdate(
      partyFilter,
      { $inc: { politicalStrength: -cost }, $set: { updatedAt: input.now } },
      { returnDocument: "after" }
    );
    if (!updated) {
      const existing = await partyCol.findOne({
        countryId: input.countryId,
        sequentialId: Number(input.partyId),
      });
      if (!existing) {
        return {
          ok: false,
          reason: "missing-row",
          effectiveCost: cost,
          currentPoliticalStrength: 0,
        };
      }
      return {
        ok: false,
        reason: "insufficient-ps",
        effectiveCost: cost,
        currentPoliticalStrength: existing.politicalStrength ?? 0,
      };
    }
    updatedPS = updated.politicalStrength;
    currentPS = updatedPS;
  }

  // Increment pressure (upsert: first spend here creates the row), clamped to
  // `PRESSURE_LADDER_MAX_VALUE`. Unclamped accumulation keeps cost pinned at
  // max for dozens of turns after spending stops, since decay is only a few
  // PS/turn. The tiny concurrency window can at worst under-count by one
  // increment, harmless given the value is capped.
  const newPressureValue = Math.min(
    currentPressure + PRESSURE_LADDER_INCREMENT,
    PRESSURE_LADDER_MAX_VALUE
  );
  await pressureCol.updateOne(
    { _id: pressureRowId },
    {
      $set: { value: newPressureValue, lastUpdatedTurn: input.turn },
      $setOnInsert: {
        countryId: input.countryId,
        partyId: input.partyId,
        stateId: pressureStateId,
      },
    },
    { upsert: true }
  );

  // Audit ledger row. Geography is the (potentially sentinel) state.
  await partyPoliticalStrengthLedgerCollection(db).insertOne({
    _id: new ObjectId(),
    countryId: input.countryId,
    partyId: input.partyId,
    stateId: input.scope === "national" ? undefined : input.stateId,
    turn: input.turn,
    source: "spend",
    delta: -cost,
    value: currentPS,
    action: input.action,
    geography: pressureStateId,
    createdAt: input.now,
  } as PartyPoliticalStrengthLedgerRow);

  return {
    ok: true,
    effectiveCost: cost,
    newPoliticalStrength: currentPS,
    newPressure: newPressureValue,
    ...(statePartyOrgId ? { statePartyOrgId } : {}),
  };
}
