/**
 * Proposal eligibility checks and enactment persistence for legislative
 * Stimulus Checks (`stimulus_checks` bill provision).
 */
import { ObjectId, type Db } from "mongodb";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { afterCommit } from "@/lib/db/sessionDb";
import { billsCollection } from "@/lib/db/repositories/bills";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stimulusCheckProgramsCollection } from "@/lib/db/repositories/stimulusCheckPrograms";
import { NATIONAL_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import { buildActiveNationalBillFilter } from "@/lib/legislature/nationalBillScope";
import type { BillStatus, StimulusChecksProvision } from "@/lib/db/types/legislation";
import { createSystemNewsPost } from "@/lib/news";
import { logger } from "@/lib/observability/logger";
import {
  buildStimulusCheckSchedule,
  describeStimulusChecksProvision,
  stimulusChecksEligibility,
  type StimulusCheckProgram,
} from "./rules";

export type StimulusProposalCheckResult =
  { ok: true } | { ok: false; status: number; error: string };

/**
 * Verify that `countryId` may introduce a stimulus checks bill on `currentTurn`:
 * no active program, no active cooldown, no pending stimulus bill, and a live
 * national budget with positive GDP.
 */
export async function checkStimulusChecksProposalEligibility(
  db: Db,
  countryId: CountryId,
  currentTurn: number
): Promise<StimulusProposalCheckResult> {
  const budgetId = getNationalBudgetId(countryId);
  const [recentPrograms, pendingBill, budget] = await Promise.all([
    stimulusCheckProgramsCollection<StimulusCheckProgram<ObjectId>>(db)
      .find(
        { countryId },
        {
          projection: {
            status: 1,
            endTurn: 1,
            cooldownUntilTurn: 1,
            disbursedTurns: 1,
            durationTurns: 1,
          },
        }
      )
      .sort({ endTurn: -1 })
      .limit(5)
      .toArray(),
    billsCollection(db).findOne(
      {
        ...buildActiveNationalBillFilter(countryId, NATIONAL_TERMINAL_STATUSES as BillStatus[]),
        "provisions.type": "stimulus_checks",
      },
      { projection: { _id: 1 } }
    ),
    federalBudgetCollection(db).findOne(
      { _id: budgetId },
      { projection: { gdp: 1, gdpSmoothed: 1 } }
    ),
  ]);

  const eligibility = stimulusChecksEligibility(recentPrograms, currentTurn);
  if (!eligibility.eligible) {
    return { ok: false, status: 409, error: eligibility.error };
  }
  if (pendingBill) {
    return {
      ok: false,
      status: 409,
      error: "A stimulus checks bill is already before this legislature.",
    };
  }
  const gdpBase = budget?.gdpSmoothed || budget?.gdp || 0;
  if (!(gdpBase > 0)) {
    return {
      ok: false,
      status: 400,
      error: "National budget GDP is unavailable to size a stimulus checks package.",
    };
  }
  return { ok: true };
}

/**
 * Persist an active `StimulusCheckProgram` when a bill containing a
 * `stimulus_checks` provision is enacted. Idempotent on `billId` and enforces
 * the active-program and 12-turn cooldown guards against concurrent enactments.
 */
export async function applyStimulusChecksProvision(
  db: Db,
  provision: StimulusChecksProvision,
  countryId: CountryId,
  currentTurn: number,
  billId: ObjectId | string,
  billTitle: string
): Promise<StimulusCheckProgram<ObjectId> | null> {
  const billObjectId = typeof billId === "string" ? new ObjectId(billId) : billId;
  const col = stimulusCheckProgramsCollection<StimulusCheckProgram<ObjectId>>(db);
  const existing = await col.findOne(
    { billId: billObjectId },
    { projection: { _id: 1, countryId: 1, status: 1, startTurn: 1, endTurn: 1 } }
  );
  if (existing) return existing;

  const recentPrograms = await col
    .find(
      { countryId },
      {
        projection: {
          status: 1,
          endTurn: 1,
          cooldownUntilTurn: 1,
          disbursedTurns: 1,
          durationTurns: 1,
        },
      }
    )
    .sort({ endTurn: -1 })
    .limit(5)
    .toArray();
  const eligibility = stimulusChecksEligibility(recentPrograms, currentTurn);
  if (!eligibility.eligible) {
    logger.warn("stimulusChecks", "Skipped enactment due to active program or cooldown", {
      countryId,
      billId: billObjectId.toHexString(),
      currentTurn,
      reason: eligibility.reason,
      untilTurn: eligibility.untilTurn,
    });
    return null;
  }

  const budgetId = getNationalBudgetId(countryId);
  const budget = await federalBudgetCollection(db).findOne(
    { _id: budgetId },
    { projection: { countryId: 1, currencyCode: 1, gdp: 1, gdpSmoothed: 1 } }
  );
  const gdpBaseLocal = budget?.gdpSmoothed || budget?.gdp || 0;
  if (!budget || !(gdpBaseLocal > 0)) {
    logger.warn("stimulusChecks", "Skipped enactment because national budget GDP is unavailable", {
      countryId,
      billId: billObjectId.toHexString(),
    });
    return null;
  }

  const currencyCode = (resolveCountryCurrencyCode(budget) ??
    COUNTRY_CURRENCY_MAP[countryId] ??
    "USD") as CurrencyCode;
  const schedule = buildStimulusCheckSchedule({
    gdpBaseLocal,
    gdpPercent: provision.gdpPercent,
    durationTurns: provision.durationTurns,
    enactedTurn: currentTurn,
  });
  if (!(schedule.totalAuthorizedLocal > 0)) return null;

  const now = new Date();
  const program: StimulusCheckProgram<ObjectId> = {
    _id: new ObjectId(),
    countryId,
    billId: billObjectId,
    billTitle: billTitle.trim() || "Stimulus Checks Act",
    currencyCode,
    gdpPercent: provision.gdpPercent,
    durationTurns: provision.durationTurns,
    gdpBaseLocal: schedule.gdpBaseLocal,
    totalAuthorizedLocal: schedule.totalAuthorizedLocal,
    enactedTurn: currentTurn,
    startTurn: schedule.startTurn,
    endTurn: schedule.endTurn,
    cooldownUntilTurn: schedule.cooldownUntilTurn,
    status: "active",
    disbursedTurns: 0,
    totalDisbursedLocal: 0,
    totalFromCashLocal: 0,
    totalFromBondsLocal: 0,
    totalWalletDistributedLocal: 0,
    totalUnfundedShortfallLocal: 0,
    disbursements: [],
    createdAt: now,
    updatedAt: now,
  };

  try {
    await col.insertOne(program);
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      return col.findOne({ billId: billObjectId });
    }
    throw error;
  }

  const countryName = getCountryConfig(countryId)?.name ?? countryId;
  const summary = describeStimulusChecksProvision(provision);
  await afterCommit(db, () =>
    createSystemNewsPost(
      `${countryName} enacted temporary stimulus checks (${summary}), disbursing from turn ${schedule.startTurn} through turn ${schedule.endTurn}.`,
      "legislation"
    )
  ).catch(() => {});

  return program;
}
