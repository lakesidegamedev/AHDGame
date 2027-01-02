/**
 * National-turn phase: move each country's investor-confidence index toward where
 * the mood in its regions and trust in its central bank put it. It never drifts
 * up past the baseline, and a figure above the baseline is left alone.
 */
import type { AnyBulkWriteOperation, Document } from "mongodb";
import type { FederalBudget } from "@/lib/db/types";
import { getDb } from "@/lib/mongodb";
import { INVESTOR_CONFIDENCE_BASELINE } from "@/lib/nationalization/constants";
import { computeConfidenceRecovery } from "@/lib/nationalization/consequences/compute";
import { investorConfidenceTarget } from "@/lib/nationalization/rules/confidenceTarget";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { getBankId } from "@/lib/centralBank/helpers";
import type { CountryId } from "@/lib/constants/countries";

/** Moves smaller than this are not worth a write. */
const MIN_STEP = 0.005;

export async function processInvestorConfidenceDecay(
  turn: number
): Promise<{ countriesHealed: number }> {
  const db = await getDb();
  const [budgets, moods, banks] = await Promise.all([
    (await getFederalBudgetCollection(db))
      .find(
        { investorConfidenceUpdatedAtTurn: { $ne: turn } },
        { projection: { countryId: 1, investorConfidence: 1 } }
      )
      .toArray(),
    macroMetricsCollection<Document>(db)
      .find({}, { projection: { countryId: 1, "economic.investorConfidence.value": 1 } })
      .toArray(),
    centralBanksCollection(db)
      .find({}, { projection: { chairInfamy: 1 } })
      .toArray(),
  ]);
  const moodByCountry = new Map<string, { sum: number; regions: number }>();
  for (const row of moods) {
    const value = row.economic?.investorConfidence?.value;
    if (!row.countryId || typeof value !== "number" || !Number.isFinite(value)) continue;
    const total = moodByCountry.get(row.countryId) ?? { sum: 0, regions: 0 };
    total.sum += value;
    total.regions += 1;
    moodByCountry.set(row.countryId, total);
  }
  const scrutinyByBank = new Map(banks.map((bank) => [String(bank._id), bank.chairInfamy]));

  const ops: AnyBulkWriteOperation<FederalBudget>[] = [];
  for (const b of budgets) {
    if (!b.countryId) continue;
    const current = b.investorConfidence ?? INVESTOR_CONFIDENCE_BASELINE;
    const mood = moodByCountry.get(b.countryId);
    const target = investorConfidenceTarget({
      mood: mood ? mood.sum / mood.regions : undefined,
      scrutiny: scrutinyByBank.get(getBankId(b.countryId as CountryId)),
    });
    if (current >= INVESTOR_CONFIDENCE_BASELINE && target >= INVESTOR_CONFIDENCE_BASELINE) continue;
    const next = computeConfidenceRecovery(current, target);
    if (!Number.isFinite(next) || Math.abs(next - current) < MIN_STEP) continue;
    ops.push({
      updateOne: {
        filter: {
          countryId: b.countryId,
          investorConfidence: b.investorConfidence ?? { $exists: false },
          investorConfidenceUpdatedAtTurn: { $ne: turn },
        },
        update: {
          $set: { investorConfidence: next, investorConfidenceUpdatedAtTurn: turn },
        },
      },
    });
  }
  if (ops.length > 0) {
    const written = await (await getFederalBudgetCollection(db)).bulkWrite(ops);
    return { countriesHealed: written.modifiedCount };
  }
  return { countriesHealed: 0 };
}
