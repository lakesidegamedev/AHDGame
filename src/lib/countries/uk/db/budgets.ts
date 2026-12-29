import { getGameStateCore } from "@/lib/gameState";
import { insertOpenBill } from "@/lib/legislature/commands/insertOpenBill";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import type { Db, ObjectId } from "mongodb";
import type { UKBudget, UKBudgetStatus } from "@/lib/countries/uk/db/budgetTypes";
import type { Bill, BillProvision } from "@/lib/db/types/legislation";
import { validateBudget } from "@/lib/countries/uk/budget/budgetValidation";
import { applyConfidenceEventToGov } from "@/lib/countries/uk/confidence/confidenceGaugeStore";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { buildAnnualBudgetProvisions } from "@/lib/countries/uk/budget/annualBudget";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { billsCollection } from "@/lib/db/repositories/bills";
import { ukBudgetsCollection } from "@/lib/db/repositories/ukBudgets";

/** The Budget uses the UK bill voting window. */
const BUDGET_VOTING_HOURS = 24;

/**
 * UK Budget persistence and lifecycle.
 * Collection: "ukBudgets", one document per fiscal year.
 *
 * Lifecycle: draft → tabled → passed | defeated. A defeat fires the
 * `budgetDefeat` confidence event (the biggest single gauge hit), linking the
 * Budget to the confidence gauge.
 */

function getUKBudgetsCollection(db: Db) {
  return ukBudgetsCollection<UKBudget>(db);
}

export async function getBudgetForFiscalYear(db: Db, fiscalYear: number): Promise<UKBudget | null> {
  const budget = await getUKBudgetsCollection(db).findOne({ fiscalYear });
  if (budget && (await legacyWithdrawnVote(db, budget))) {
    return { ...budget, status: "draft", tabledAt: null };
  }
  return budget;
}

async function legacyWithdrawnVote(db: Db, budget: UKBudget) {
  if (budget.status !== "tabled" || budget.voteBillId || !budget.tabledAt) return null;
  return billsCollection(db).findOne(
    {
      countryId: "UK",
      category: "budget",
      budgetFiscalYear: budget.fiscalYear,
      proposedAt: budget.tabledAt,
      status: "withdrawn",
    },
    { projection: { _id: 1 } }
  );
}

interface BudgetVoteIdentity {
  fiscalYear: number;
  billId: ObjectId;
  proposedAt: Date;
}

function tabledVoteFilter({ fiscalYear, billId, proposedAt }: BudgetVoteIdentity) {
  return {
    fiscalYear,
    status: "tabled" as const,
    $or: [{ voteBillId: billId }, { voteBillId: { $exists: false }, tabledAt: proposedAt }],
  };
}

export async function reopenWithdrawnUKBudget(
  db: Db,
  vote: BudgetVoteIdentity,
  now: Date
): Promise<void> {
  await getUKBudgetsCollection(db).updateOne(tabledVoteFilter(vote), {
    $set: { status: "draft", tabledAt: null, updatedAt: now },
    $unset: { voteBillId: "" },
  });
}

/**
 * Ensure a draft Budget exists for a fiscal year so the Chancellor has something
 * to author when the annual cycle opens. Idempotent: a no-op if any budget
 * (draft or resolved) already exists for the year. Returns true if it created one.
 * Seeds empty tax/programme maps for the Chancellor to fill.
 */
export async function ensureBudgetDraftForFiscalYear(
  db: Db,
  fiscalYear: number,
  now: Date
): Promise<boolean> {
  const col = getUKBudgetsCollection(db);
  const existing = await col.findOne({ fiscalYear });
  if (existing) return false;
  try {
    await col.insertOne({
      fiscalYear,
      status: "draft",
      chancellorCharacterId: null,
      taxRates: {},
      programLevels: {},
      createdAt: now,
      updatedAt: now,
    } as UKBudget);
    return true;
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000 || boundSession(db)) throw error;
    return false;
  }
}

export interface UpsertBudgetDraftInput {
  fiscalYear: number;
  chancellorCharacterId: ObjectId | null;
  taxRates: Record<string, number>;
  programLevels: Record<string, number>;
  now: Date;
}

export interface BudgetOpResult {
  ok: boolean;
  error?: string;
}

export interface TabledBudgetResult extends BudgetOpResult {
  billId?: ObjectId;
}

/**
 * Create/update a draft Budget for a fiscal year. Refuses to edit a Budget that
 * has already been tabled or resolved (immutable once before the Commons).
 */
export async function upsertBudgetDraft(
  db: Db,
  input: UpsertBudgetDraftInput
): Promise<BudgetOpResult> {
  const col = getUKBudgetsCollection(db);
  const existing = await col.findOne({ fiscalYear: input.fiscalYear });
  if (existing && existing.status !== "draft") {
    const withdrawn = await legacyWithdrawnVote(db, existing);
    if (!withdrawn || !existing.tabledAt) return { ok: false, error: "budget already tabled" };
    await reopenWithdrawnUKBudget(
      db,
      { fiscalYear: input.fiscalYear, billId: withdrawn._id, proposedAt: existing.tabledAt },
      input.now
    );
  }
  try {
    const updated = await col.updateOne(
      { fiscalYear: input.fiscalYear, status: "draft" },
      {
        $set: {
          chancellorCharacterId: input.chancellorCharacterId,
          taxRates: input.taxRates,
          programLevels: input.programLevels,
          updatedAt: input.now,
        },
        $setOnInsert: {
          fiscalYear: input.fiscalYear,
          status: "draft" as UKBudgetStatus,
          createdAt: input.now,
        },
      },
      { upsert: true }
    );
    return updated.matchedCount === 1 || updated.upsertedCount === 1
      ? { ok: true }
      : { ok: false, error: "budget already tabled" };
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000 || boundSession(db)) throw error;
    return { ok: false, error: "budget changed before it could be saved" };
  }
}

/** Table a draft Budget before the Commons. Validates it first. */
export async function tableBudget(db: Db, fiscalYear: number, now: Date): Promise<BudgetOpResult> {
  const col = getUKBudgetsCollection(db);
  const budget = await col.findOne({ fiscalYear });
  if (!budget) return { ok: false, error: "no budget to table" };
  if (budget.status !== "draft") return { ok: false, error: "budget already tabled" };

  const valid = validateBudget({
    taxRates: budget.taxRates ?? {},
    programLevels: budget.programLevels ?? {},
  });
  if (!valid.ok) return valid;

  const updated = await col.updateOne(
    { fiscalYear, status: "draft" },
    { $set: { status: "tabled", tabledAt: now, updatedAt: now } }
  );
  if (updated.matchedCount === 0) return { ok: false, error: "budget already tabled" };
  return { ok: true };
}

/**
 * Create the Budget's vote-vehicle bill so MPs vote on it through the normal UK
 * Commons lifecycle, including whips. Its ordinary policy provisions are the
 * executable Budget. `budgetFiscalYear` links the vote outcome back to the
 * annual Budget document. Returns the bill id.
 */
export async function createBudgetBill(
  db: Db,
  args: {
    fiscalYear: number;
    chancellorCharacterId: ObjectId | null;
    chancellorName: string | null;
    chancellorParty: string | null;
    currentTurn: number;
    now: Date;
    provisions: BillProvision[];
  }
): Promise<ObjectId> {
  const countryId = "UK" as const;
  const bill: Omit<Bill, "_id"> = {
    countryId,
    stateId: getNationalDocId(countryId) ?? "uk_national",
    title: `Budget ${args.fiscalYear}`,
    summary: `The annual Budget for fiscal year ${args.fiscalYear}, tabled by HM Treasury.`,
    originChamber: "commons",
    currentChamber: "commons",
    sponsorId: args.chancellorCharacterId,
    sponsorName: args.chancellorName ?? "HM Treasury",
    ...(args.chancellorParty ? { sponsorParty: args.chancellorParty } : {}),
    ...(args.chancellorCharacterId ? {} : { adminProposed: true }),
    status: "active",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    category: "budget",
    budgetFiscalYear: args.fiscalYear,
    provisions: args.provisions,
    proposedAt: args.now,
    proposedTurn: args.currentTurn,
    votingStartedAt: args.now,
    votingEndsAt: new Date(args.now.getTime() + BUDGET_VOTING_HOURS * 60 * 60 * 1000),
    votingEndsOnTurn: args.currentTurn + BUDGET_VOTING_HOURS,
    createdAt: args.now,
    updatedAt: args.now,
  };
  const res = await insertOpenBill(db, bill);
  return res.insertedId;
}

export async function tableBudgetWithBill(
  db: Db,
  args: Parameters<typeof createBudgetBill>[1]
): Promise<TabledBudgetResult> {
  return withAtomicResult(db, (db) => tableBudgetWithBillInTransaction(db, args));
}

async function tableBudgetWithBillInTransaction(
  db: Db,
  args: Parameters<typeof createBudgetBill>[1]
): Promise<TabledBudgetResult> {
  const tabled = await tableBudget(db, args.fiscalYear, args.now);
  if (!tabled.ok) return tabled;

  let billId: ObjectId;
  try {
    billId = await createBudgetBill(db, args);
  } catch (error) {
    if (boundSession(db)) throw error;
    let existingBill: Pick<Bill, "_id"> | null;
    try {
      existingBill = await billsCollection(db).findOne(
        {
          countryId: "UK",
          budgetFiscalYear: args.fiscalYear,
          proposedAt: args.now,
          status: "active",
        },
        { projection: { _id: 1 } }
      );
    } catch {
      throw error;
    }
    if (!existingBill?._id) {
      await getUKBudgetsCollection(db).updateOne(
        { fiscalYear: args.fiscalYear, status: "tabled", tabledAt: args.now },
        { $set: { status: "draft", tabledAt: null, updatedAt: args.now } }
      );
      throw error;
    }
    billId = existingBill._id;
  }
  await getUKBudgetsCollection(db).updateOne(
    { fiscalYear: args.fiscalYear, status: "tabled", tabledAt: args.now },
    { $set: { voteBillId: billId } }
  );
  return { ok: true, billId };
}

export async function compileAndTableBudget(
  db: Db,
  input: UpsertBudgetDraftInput & { chancellorName: string | null; chancellorParty: string | null }
): Promise<TabledBudgetResult & { status?: number }> {
  try {
    return await withAtomicResult(db, async (db) => {
      const current = await getBudgetForFiscalYear(db, input.fiscalYear);
      if (current && current.status !== "draft") {
        return { ok: false, status: 409, error: "budget already tabled" };
      }
      const compiled = await buildAnnualBudgetProvisions(db, input);
      if (!compiled.ok) return { ...compiled, status: 400 };
      const saved = await upsertBudgetDraft(db, input);
      if (!saved.ok) return { ...saved, status: 409 };
      const gameState = await getGameStateCore(db);
      return tableBudgetWithBillInTransaction(db, {
        ...input,
        currentTurn: gameState?.currentTurn ?? 0,
        provisions: compiled.provisions,
      });
    });
  } catch (error) {
    const duplicate = error as { code?: number; keyPattern?: { fiscalYear?: number } };
    if (duplicate?.code !== 11000 || duplicate.keyPattern?.fiscalYear !== 1) {
      throw error;
    }
    return { ok: false, status: 409, error: "budget changed before it could be tabled" };
  }
}

export interface BudgetResolution {
  ok: boolean;
  passed: boolean;
  /** True when the defeat produced a confidence hit. */
  confidenceHit: boolean;
  error?: string;
}

/**
 * Apply an explicit pass/fail outcome to a tabled Budget (e.g. mirroring the
 * result of its vote-vehicle bill, whose pass rule may differ from a raw
 * majority). Sets status and, on defeat, fires the budgetDefeat confidence hit.
 */
export async function applyBudgetOutcome(
  db: Db,
  args: BudgetVoteIdentity & {
    passed: boolean;
    votesFor?: number;
    votesAgainst?: number;
    now: Date;
  }
): Promise<BudgetResolution> {
  return withSessionDb(db, (db) => applyBudgetOutcomeInTransaction(db, args));
}

async function applyBudgetOutcomeInTransaction(
  db: Db,
  args: BudgetVoteIdentity & {
    passed: boolean;
    votesFor?: number;
    votesAgainst?: number;
    now: Date;
  }
): Promise<BudgetResolution> {
  const col = getUKBudgetsCollection(db);
  const filter = tabledVoteFilter(args);
  const budget = await col.findOne(filter);
  if (!budget) {
    return {
      ok: false,
      passed: false,
      confidenceHit: false,
      error: "budget vote no longer active",
    };
  }

  const updated = await col.updateOne(filter, {
    $set: {
      status: args.passed ? "passed" : "defeated",
      votesFor: args.votesFor ?? budget.votesFor ?? 0,
      votesAgainst: args.votesAgainst ?? budget.votesAgainst ?? 0,
      resolvedAt: args.now,
      updatedAt: args.now,
    },
  });
  if (!updated.matchedCount) {
    return {
      ok: false,
      passed: false,
      confidenceHit: false,
      error: "budget vote no longer active",
    };
  }

  if (!args.passed) {
    await applyConfidenceEventToGov(db, { kind: "budgetDefeat" }, args.now);
    return { ok: true, passed: false, confidenceHit: true };
  }
  await applyConfidenceEventToGov(db, { kind: "budgetPass" }, args.now);
  return { ok: true, passed: true, confidenceHit: false };
}
