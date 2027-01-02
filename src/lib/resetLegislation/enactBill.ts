import { boundSession } from "@/lib/db/sessionDb";
import { bookRegionalLawDemand } from "./regionalEnactmentBudget";
import { regionalStateBudgetCategory } from "./rules/regionalBudgetCategory";
/** Transactional persistence shell for a server-authored v2 law bill. */
import { applyV2VoterReactions, type V2BillBallots } from "./voterReactions";
import type { Db, ObjectId } from "mongodb";
import type { Bill, ResetLawProvision } from "@/lib/db/types/legislation";
import type { StateBill } from "@/lib/db/types/stateBill";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { RESET_V2_COUNTRIES, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import type { ResetCountry } from "./fundingOwner";
import { resetLawFamilyById } from "./catalog";
import { withPostLaunchReferences } from "./rules/postLaunchReferences";
import type { ResetLawOpeningBoard } from "./rules/openingBoard";
import { enactReviewedBill } from "./rules/billEnactment";
import type { ResetDepartmentAccountSnapshot } from "@/lib/resetFinance/rules/liveDepartmentAccount";
import type { ResetLawEnactmentReceipt, ResetLawProgramDocument } from "./program";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import { resetDepartmentAccountsCollection } from "@/lib/db/repositories/resetDepartmentAccounts";
import { resetLawOpeningBoardsCollection } from "@/lib/db/repositories/resetLawOpeningBoards";
import { resetLawEnactmentReceiptsCollection } from "@/lib/db/repositories/resetLawEnactmentReceipts";

function resetLawProvisions(bill: Pick<Bill | StateBill, "provisions">): ResetLawProvision[] {
  return (bill.provisions ?? []).filter(
    (provision): provision is ResetLawProvision => provision.type === "reset_law"
  );
}

export async function applyResetLawBillEnactment(
  db: Db,
  bill: Pick<Bill | StateBill, "_id" | "countryId" | "provisions"> &
    V2BillBallots & { stateId?: string },
  turn: number
): Promise<{ applied: boolean; programs: number }> {
  const frozen = resetLawProvisions(bill);
  if (frozen.length === 0) return { applied: false, programs: 0 };
  if (frozen.some((provision) => provision.scope === "regional")) {
    return applyRegionalResetLawBillEnactment(db, bill, frozen, turn);
  }
  const country = bill.countryId;
  if (!country || !(RESET_V2_COUNTRIES as readonly string[]).includes(country)) {
    throw new Error("A v2 law bill needs a supported country");
  }
  const resetCountry = country as ResetCountry;
  if (!Number.isSafeInteger(turn) || turn < 1) throw new Error("Invalid v2 enactment turn");
  const receiptId = bill._id.toString();
  return enactmentTransaction(db, async (session) => {
    const existingReceipt = await resetLawEnactmentReceiptsCollection<ResetLawEnactmentReceipt>(
      db
    ).findOne({ _id: receiptId }, { session });
    if (existingReceipt) return { applied: false, programs: existingReceipt.programIds.length };
    const gameState = await gameStateCollection(db).findOne(
      { _id: "current" },
      {
        session,
        projection: {
          preset: 1,
          resetWorldId: 1,
          currentYear: 1,
          startingYear: 1,
          metricsSystemVersion: 1,
          legislationSystemVersion: 1,
          resetVersionSeeds: 1,
        },
      }
    );
    if (
      !gameState?.resetWorldId ||
      resetSystemVersionsForCountry(gameState, RESET_V2_READY, country).legislation !== "v2"
    ) {
      throw new Error("Legislation v2 is not enabled for this enacted bill");
    }
    if (frozen.some((provision) => provision.scope !== "national" || provision.regionId)) {
      throw new Error("National enactment received a regional v2 provision");
    }
    const worldId = gameState.resetWorldId;
    const [board, existingPrograms, accounts] = await Promise.all([
      resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db).findOne(
        { _id: `${country}:national`, worldId },
        { session }
      ),
      resetLawProgramsCollection<ResetLawProgramDocument>(db)
        .find({ worldId, country: resetCountry, scope: "national" }, { session })
        .toArray(),
      resetDepartmentAccountsCollection<ResetDepartmentAccountSnapshot>(db)
        .find({ worldId, countryId: resetCountry }, { session })
        .toArray(),
    ]);
    if (!board) throw new Error("The v2 current-law board is unavailable at enactment");
    const references = withPostLaunchReferences(board);
    const existingByFamily = new Map(
      existingPrograms.map((program) => [program.familyId, program])
    );
    const reviewed = frozen.map((provision) => {
      const family = resetLawFamilyById(provision.familyId);
      const reference = references[provision.familyId];
      if (
        !family ||
        !reference ||
        provision.reviewedOption.familyId !== provision.familyId ||
        provision.reviewedOption.country !== country ||
        provision.reviewedOption.scope !== "national" ||
        provision.reviewedOption.choice !== provision.choice
      ) {
        throw new Error(`Invalid frozen v2 provision ${provision.familyId}`);
      }
      return {
        family,
        reference,
        option: provision.reviewedOption,
        openingChoice: provision.currentChoiceSnapshot,
        openingFundingAccountId: provision.reviewedOption.fundingAccountId,
      };
    });
    const enactment = enactReviewedBill({
      provisions: reviewed,
      existingPrograms,
      year: gameState.currentYear ?? gameState.startingYear ?? 1991,
      turn,
    });
    const accountById = new Map(accounts.map((account) => [account._id, account]));
    const deltas = new Map<string, Map<string, number>>();
    const addDelta = (accountId: string, familyId: string, amount: number) => {
      const byFamily = deltas.get(accountId) ?? new Map<string, number>();
      byFamily.set(familyId, (byFamily.get(familyId) ?? 0) + amount);
      deltas.set(accountId, byFamily);
    };
    for (const [index, transition] of enactment.transitions.entries()) {
      const provision = frozen[index]!;
      const current = existingByFamily.get(provision.familyId);
      if (current) {
        addDelta(current.fundingAccountId, provision.familyId, -current.annualAgencyAllocation);
      } else {
        const newlySuperseded = new Set(provision.reviewedOption.supersedesSourceIds);
        const openingReduction = references[provision.familyId]!.sourceComponents.reduce(
          (sum, source) =>
            sum +
            (newlySuperseded.has(source.sourceId) &&
            source.fiscalRole === "single-booked-owner" &&
            source.fiscalOwner === provision.familyId
              ? source.annualBooked
              : 0),
          0
        );
        addDelta(provision.reviewedOption.fundingAccountId, provision.familyId, -openingReduction);
      }
      addDelta(
        provision.reviewedOption.fundingAccountId,
        provision.familyId,
        provision.reviewedOption.annualAllocation
      );
      const program: ResetLawProgramDocument = {
        _id: `${worldId}:${country}:national:${provision.familyId}`,
        worldId,
        enactedByBillId: bill._id as ObjectId,
        ...transition.program,
        titleSnapshot: provision.titleSnapshot,
        descriptionSnapshot: provision.descriptionSnapshot,
        balanceBasis: provision.balanceBasis,
        primaryMetricEffects: provision.primaryMetricEffectsSnapshot,
      };
      await resetLawProgramsCollection<ResetLawProgramDocument>(db).replaceOne(
        { _id: program._id, worldId },
        program,
        { upsert: true, session }
      );
    }
    // The current-law roster only counts a family on its enacted funder, and
    // never on a national account once it is left to the states. Any demand
    // still booked elsewhere (an earlier funder, rounding left by a boundary
    // conversion, or opening residue) would block every later cash turn, so
    // it follows the family to its funder or ends with the federal program.
    let strandedAnnualDelta = 0;
    for (const provision of frozen) {
      const funder = provision.reviewedOption.fundingAccountId;
      const leaving = provision.choice === "leave_to_states";
      for (const account of accounts) {
        const booked = account.familyAnnualDemand[provision.familyId];
        if (booked === undefined) continue;
        if (account._id === funder && !leaving) continue;
        const projected = booked + (deltas.get(account._id)?.get(provision.familyId) ?? 0);
        if (projected <= 0) continue;
        addDelta(account._id, provision.familyId, -projected);
        if (leaving) strandedAnnualDelta -= projected;
        else addDelta(funder, provision.familyId, projected);
      }
    }
    let defenseAnnualDelta = 0;
    let intelligenceAnnualDelta = 0;
    for (const [accountId, familyDeltas] of deltas) {
      const account = accountById.get(accountId);
      if (!account) throw new Error(`Missing v2 funding account ${accountId}`);
      const nextFamilies = { ...account.familyAnnualDemand };
      let accountDelta = 0;
      for (const [familyId, delta] of familyDeltas) {
        const next = (nextFamilies[familyId] ?? 0) + delta;
        if (!Number.isSafeInteger(next) || next < 0) {
          throw new Error(`Invalid v2 family authority ${accountId}:${familyId}`);
        }
        nextFamilies[familyId] = next;
        accountDelta += delta;
      }
      const nextAuthority = account.annualAuthority + accountDelta;
      const nextGross = account.grossAnnualClaim + accountDelta;
      if (
        !Number.isSafeInteger(nextAuthority) ||
        nextAuthority < 0 ||
        !Number.isSafeInteger(nextGross) ||
        nextGross < 0 ||
        Object.values(nextFamilies).reduce((sum, amount) => sum + amount, 0) !== nextAuthority
      ) {
        throw new Error(`V2 department authority does not reconcile ${accountId}`);
      }
      const written = await resetDepartmentAccountsCollection<ResetDepartmentAccountSnapshot>(
        db
      ).updateOne(
        {
          _id: accountId,
          worldId,
          annualAuthority: account.annualAuthority,
          familyAnnualDemand: account.familyAnnualDemand,
        },
        {
          $set: {
            annualAuthority: nextAuthority,
            grossAnnualClaim: nextGross,
            familyAnnualDemand: nextFamilies,
            programAllocationPercents: {
              ...account.programAllocationPercents,
              ...Object.fromEntries([...familyDeltas.keys()].map((familyId) => [familyId, 100])),
            },
          },
        },
        { session }
      );
      if (written.matchedCount !== 1)
        throw new Error("V2 department authority changed concurrently");
      if (account.externallySettled && familyDeltas.has("L48")) defenseAnnualDelta += accountDelta;
      if (account.externallySettled && familyDeltas.has("L53"))
        intelligenceAnnualDelta += accountDelta;
    }
    const totalSpendingDelta = enactment.annualAllocationDelta + strandedAnnualDelta;
    if (totalSpendingDelta !== 0 || defenseAnnualDelta !== 0 || intelligenceAnnualDelta !== 0) {
      const spendingIncrement: Record<string, number> = {
        "spending.total": totalSpendingDelta,
      };
      if (defenseAnnualDelta !== 0) {
        spendingIncrement["spending.byCategory.defense"] = defenseAnnualDelta;
      }
      // The intelligence appropriation line reads this category each turn.
      if (intelligenceAnnualDelta !== 0) {
        spendingIncrement["spending.byCategory.intelligence"] = intelligenceAnnualDelta;
      }
      const written = await federalBudgetCollection(db).updateOne(
        { countryId: country },
        {
          $inc: spendingIncrement,
        },
        { session }
      );
      if (written.matchedCount !== 1) throw new Error("V2 national budget is unavailable");
    }
    const programIds = frozen.map(
      (provision) => `${worldId}:${country}:national:${provision.familyId}`
    );
    await applyV2VoterReactions(
      db,
      bill,
      country,
      frozen,
      new Map(existingPrograms.map((program) => [program.familyId, program.choice])),
      session
    );
    await resetLawEnactmentReceiptsCollection<ResetLawEnactmentReceipt>(db).insertOne(
      {
        _id: receiptId,
        worldId,
        countryId: country,
        turn,
        programIds,
        annualAllocationDelta: enactment.annualAllocationDelta,
        transitionClaim: enactment.transitionClaim,
      },
      { session }
    );
    return { applied: true, programs: programIds.length };
  });
}

async function applyRegionalResetLawBillEnactment(
  db: Db,
  bill: Pick<Bill | StateBill, "_id" | "countryId"> & V2BillBallots & { stateId?: string },
  frozen: readonly ResetLawProvision[],
  turn: number
): Promise<{ applied: boolean; programs: number }> {
  const country = bill.countryId;
  const regionId = bill.stateId?.toUpperCase();
  if (!country || !(RESET_V2_COUNTRIES as readonly string[]).includes(country) || !regionId) {
    throw new Error("A regional v2 law bill needs a supported jurisdiction");
  }
  if (
    frozen.some((provision) => provision.scope !== "regional" || provision.regionId !== regionId)
  ) {
    throw new Error("Regional enactment received a cross-jurisdiction v2 provision");
  }
  if (!Number.isSafeInteger(turn) || turn < 1) throw new Error("Invalid v2 enactment turn");
  const resetCountry = country as ResetCountry;
  const receiptId = bill._id.toString();
  return enactmentTransaction(db, async (session) => {
    const receipts = resetLawEnactmentReceiptsCollection<ResetLawEnactmentReceipt>(db);
    const existingReceipt = await receipts.findOne({ _id: receiptId }, { session });
    if (existingReceipt) return { applied: false, programs: existingReceipt.programIds.length };
    const gameState = await gameStateCollection(db).findOne(
      { _id: "current" },
      {
        session,
        projection: {
          preset: 1,
          resetWorldId: 1,
          currentYear: 1,
          startingYear: 1,
          metricsSystemVersion: 1,
          legislationSystemVersion: 1,
          resetVersionSeeds: 1,
        },
      }
    );
    if (
      !gameState?.resetWorldId ||
      resetSystemVersionsForCountry(gameState, RESET_V2_READY, country).legislation !== "v2"
    ) {
      throw new Error("Legislation v2 is not enabled for this enacted bill");
    }
    const worldId = gameState.resetWorldId;
    const [board, existingPrograms] = await Promise.all([
      resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db).findOne(
        { _id: `${country}:${regionId}`, worldId },
        { session }
      ),
      resetLawProgramsCollection<ResetLawProgramDocument>(db)
        .find({ worldId, country: resetCountry, scope: "regional", regionId }, { session })
        .toArray(),
    ]);
    if (!board) throw new Error("The regional v2 current-law board is unavailable at enactment");
    const references = withPostLaunchReferences(board);
    const reviewed = frozen.map((provision) => {
      const family = resetLawFamilyById(provision.familyId);
      const reference = references[provision.familyId];
      if (
        !family ||
        !reference ||
        provision.reviewedOption.familyId !== provision.familyId ||
        provision.reviewedOption.country !== country ||
        provision.reviewedOption.scope !== "regional" ||
        provision.reviewedOption.choice !== provision.choice ||
        provision.reviewedOption.fundingAccountId !== "regional_budget"
      ) {
        throw new Error(`Invalid frozen regional v2 provision ${provision.familyId}`);
      }
      return {
        family,
        reference,
        option: provision.reviewedOption,
        openingChoice: provision.currentChoiceSnapshot,
        openingFundingAccountId: "regional_budget",
      };
    });
    const enactment = enactReviewedBill({
      provisions: reviewed,
      existingPrograms,
      year: gameState.currentYear ?? gameState.startingYear ?? 1991,
      turn,
    });
    const programIds: string[] = [];
    const bookedPrograms: ResetLawProgramDocument[] = [];
    for (const [index, transition] of enactment.transitions.entries()) {
      const provision = frozen[index]!;
      const program: ResetLawProgramDocument = {
        _id: `${worldId}:${country}:${regionId}:${provision.familyId}`,
        worldId,
        regionId,
        enactedByBillId: bill._id as ObjectId,
        ...transition.program,
        titleSnapshot: provision.titleSnapshot,
        descriptionSnapshot: provision.descriptionSnapshot,
        balanceBasis: provision.balanceBasis,
        primaryMetricEffects: provision.primaryMetricEffectsSnapshot,
      };
      await resetLawProgramsCollection<ResetLawProgramDocument>(db).replaceOne(
        { _id: program._id, worldId },
        program,
        { upsert: true, session }
      );
      programIds.push(program._id);
      bookedPrograms.push(program);
    }
    const categoryDeltas: Record<string, number> = {};
    for (const transition of enactment.transitions) {
      const category = regionalStateBudgetCategory(transition.program.familyId);
      categoryDeltas[category] = (categoryDeltas[category] ?? 0) + transition.annualAllocationDelta;
    }
    await bookRegionalLawDemand(db, {
      country: resetCountry,
      regionId,
      delta: enactment.annualAllocationDelta,
      programs: bookedPrograms,
      categoryDeltas,
      session,
    });
    await applyV2VoterReactions(
      db,
      bill,
      country,
      frozen,
      new Map(existingPrograms.map((program) => [program.familyId, program.choice])),
      session
    );
    await receipts.insertOne(
      {
        _id: receiptId,
        worldId,
        countryId: country,
        turn,
        programIds,
        annualAllocationDelta: enactment.annualAllocationDelta,
        transitionClaim: enactment.transitionClaim,
      },
      { session }
    );
    return { applied: true, programs: programIds.length };
  });
}

async function enactmentTransaction<T>(
  db: Db,
  work: (session: import("mongodb").ClientSession) => Promise<T>
): Promise<T> {
  const session = boundSession(db);
  return session ? work(session) : runRequiredTransaction(work, { client: db.client });
}
