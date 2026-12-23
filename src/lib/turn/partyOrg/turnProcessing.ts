import type { Db } from "mongodb";
import { withTurnValueSettlement } from "../withTurnValueSettlement";
// src/lib/turn/partyOrg/turnProcessing.ts
import { getDb } from "@/lib/mongodb";
import type { Filter } from "mongodb";
import type { StatePartyOrg } from "@/lib/db/types";
import {
  MIDTERM_ORG_DECAY_GRACE_MULTIPLIER,
  MIDTERM_ORG_DECAY_RATE_MULTIPLIER,
} from "@/lib/constants/partyOrg";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { isUSMidtermLeadInWindow } from "@/lib/countries/us/elections/midtermTiming";
import {
  applyOrganizationDecay,
  type OrganizationDecayPenalty,
} from "@/lib/parties/rules/organizationBucket";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

/**
 * Process party org changes for all state parties each turn.
 *
 * The rules core owns legacy bootstrap, inactivity grace, unit decay, and share
 * derivation. This shell performs one projected read and one batched write.
 */
export async function processPartyOrgTurn(currentTurn: number, now = new Date()): Promise<void> {
  const db = await getDb();
  await withTurnValueSettlement(db, "party-organization-decay", currentTurn, (db) =>
    decayOrganization(db, currentTurn, now)
  );
}

async function resolveUsMidtermOrgPenalty(db: Db): Promise<OrganizationDecayPenalty | null> {
  const gsCol = gameStateCollection<{ _id: string; currentYear?: number; preset?: string }>(db);
  if (typeof gsCol?.findOne !== "function") return null;
  const gs = await gsCol.findOne({ _id: "current" }, { projection: { currentYear: 1, preset: 1 } });
  if (!isUSMidtermLeadInWindow({ currentYear: gs?.currentYear, preset: gs?.preset })) {
    return null;
  }

  const officialsCol = electedOfficialsCollection(db);
  if (typeof officialsCol?.find !== "function") return null;
  const cursor = officialsCol.find(
    { officeType: "president" },
    { sort: { electedAt: -1 }, projection: { countryId: 1, party: 1 } }
  );
  if (typeof cursor?.toArray !== "function") return null;
  const presidents = await cursor.toArray();
  const president = presidents.find(
    (official) => official?.party && countryHasFeature("usLib", official.countryId ?? "")
  );
  if (!president?.party) return null;

  return {
    partyId: president.party,
    graceMultiplier: MIDTERM_ORG_DECAY_GRACE_MULTIPLIER,
    rateMultiplier: MIDTERM_ORG_DECAY_RATE_MULTIPLIER,
  };
}

async function decayOrganization(db: Db, currentTurn: number, now: Date): Promise<void> {
  const statePartyOrgCol = statePartyOrgCollection(db);

  const [allSpo, usMidtermPenalty] = await Promise.all([
    statePartyOrgCol
      .find({})
      .project<
        Pick<
          StatePartyOrg,
          | "_id"
          | "countryId"
          | "stateId"
          | "partyId"
          | "organization"
          | "organizationUnits"
          | "lastOrganizationBuildTurn"
        >
      >({
        _id: 1,
        countryId: 1,
        stateId: 1,
        partyId: 1,
        organization: 1,
        organizationUnits: 1,
        lastOrganizationBuildTurn: 1,
      })
      .toArray(),
    resolveUsMidtermOrgPenalty(db),
  ]);

  const rowsByRegion = new Map<string, typeof allSpo>();
  for (const row of allSpo) {
    const key = `${row.countryId}:${row.stateId}`;
    const rows = rowsByRegion.get(key) ?? [];
    rows.push(row);
    rowsByRegion.set(key, rows);
  }

  const updates: Array<{
    updateOne: {
      filter: Filter<StatePartyOrg>;
      update: { $set: Partial<StatePartyOrg> };
    };
  }> = [];

  for (const rows of rowsByRegion.values()) {
    const countryId = rows[0]?.countryId;
    const result = applyOrganizationDecay(
      rows.map((row) => ({
        id: row._id,
        partyId: row.partyId,
        organization: row.organization ?? 0,
        organizationUnits: row.organizationUnits,
        lastOrganizationBuildTurn: row.lastOrganizationBuildTurn,
      })),
      currentTurn,
      { decayPenalty: countryId && countryHasFeature("usLib", countryId) ? usMidtermPenalty : null }
    );

    for (const resolved of result.rows) {
      const original = rows.find((row) => row._id === resolved.id);
      if (!original) continue;
      const changed =
        original.organizationUnits !== resolved.organizationUnits ||
        original.lastOrganizationBuildTurn !== resolved.lastOrganizationBuildTurn ||
        Math.abs((original.organization ?? 0) - resolved.organization) >= 0.00005;
      if (!changed) continue;

      updates.push({
        updateOne: {
          // Preserve a Build Org click that lands after this phase's read.
          // Both the durable balance and activity clock must still match the
          // snapshot before decay or legacy bootstrap may replace them.
          filter: {
            _id: original._id,
            $and: [
              original.organizationUnits === undefined
                ? { organizationUnits: { $exists: false } }
                : { organizationUnits: original.organizationUnits },
              original.lastOrganizationBuildTurn === undefined
                ? { lastOrganizationBuildTurn: { $exists: false } }
                : { lastOrganizationBuildTurn: original.lastOrganizationBuildTurn },
            ],
          },
          update: {
            $set: {
              organizationUnits: resolved.organizationUnits,
              lastOrganizationBuildTurn: resolved.lastOrganizationBuildTurn,
              organization: resolved.organization,
              updatedAt: now,
            },
          },
        },
      });
    }
  }

  if (updates.length > 0) {
    await statePartyOrgCol.bulkWrite(updates);
  }
}
