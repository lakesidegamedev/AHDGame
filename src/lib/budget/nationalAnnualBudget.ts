import { resolveAnnualAppropriationsEnforcement } from "@/lib/appropriations/runtimeFlag";
import { MongoServerError, ObjectId, type Db } from "mongodb";
import { withAtomicStatusResult } from "@/lib/api/withAtomicStatusResult";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { type Bill, type BillStatus } from "@/lib/db/types/legislation";
import type { Character } from "@/lib/db/types/character";
import type { GameState } from "@/lib/db/types/gameState";
import { billsCollection } from "@/lib/db/repositories/bills";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { resetDepartmentAccountsCollection } from "@/lib/db/repositories/resetDepartmentAccounts";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { COUNTRY_CONFIGS, getCountryConfig } from "@/lib/constants/countries";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { insertOpenBill } from "@/lib/legislature/commands/insertOpenBill";
import { getGameState } from "@/lib/gameState";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import type { ResetDepartmentAccountSnapshot } from "@/lib/resetFinance/rules/liveDepartmentAccount";
import {
  activeDepartmentProgramFundingControl,
  type CurrentNationalLawProgram,
} from "@/lib/resetCabinet/rules/programRoster";
import { DEPARTMENT_DEFINITIONS } from "@/lib/governmentFinance/departmentCatalog";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { calculateFiscalYearForCountry } from "@/lib/countrySystems/fiscalCalendar";
import {
  deriveDepartmentAppropriationsFromSupplyPlan,
  isAnnualAppropriationCountry,
  type AnnualAppropriationCountry,
  type DepartmentAppropriation,
} from "./rules/annualAppropriations";
import type { SupplyPlan } from "@/lib/appropriations/rules";

import { findEnactedAnnualBudget } from "./annualBudgetRecords";
import { annualBudgetsCollection } from "@/lib/db/repositories/annualBudgets";
import type { NationalAnnualBudget } from "@/lib/db/types/annualBudget";

function budgetId(worldId: string, countryId: AnnualAppropriationCountry, fiscalYear: number) {
  return `${worldId}:${countryId}:${fiscalYear}`;
}

const REPLACEABLE_STATUSES = new Set<BillStatus>([
  "failed",
  "withdrawn",
  "floor_denied",
  "vetoed",
  "override_failed",
]);

export function annualBudgetWorld(state: GameState | null, countryId: AnnualAppropriationCountry) {
  if (
    !state?.resetWorldId ||
    resetSystemVersionsForCountry(state, RESET_V2_READY, countryId).cabinet !== "v2"
  )
    return null;
  return {
    worldId: state.resetWorldId,
    fiscalYear: calculateFiscalYearForCountry(
      countryId,
      state.currentYear ??
        (state.startingYear ?? STARTING_YEAR) +
          Math.floor((state.currentTurn - 1) / TURNS_PER_YEAR),
      state.currentTurn
    ),
  };
}

async function getAuthor(db: Db, countryId: AnnualAppropriationCountry, preset?: string) {
  if (countryId === COUNTRY_CONFIGS.US.id) {
    const president = await electedOfficialsCollection(db).findOne({
      countryId,
      officeType: "president",
      isNPP: { $ne: true },
    });
    return { characterId: president?.characterId, government: null };
  }
  const cabinetId = getCountryConfig(countryId, preset).financeMinisterCabinetId;
  const [minister, government] = await Promise.all([
    cabinetId ? cabinetMembersCollection(db).findOne({ countryId, positionId: cabinetId }) : null,
    getGovernmentFormationsCollection(db).findOne({ _id: countryId, status: "formed" }),
  ]);
  return {
    characterId: government ? (minister?.characterId ?? government.pmCharacterId) : null,
    government,
  };
}

async function departmentRoster(db: Db, countryId: AnnualAppropriationCountry, worldId: string) {
  const [accounts, programs] = await Promise.all([
    resetDepartmentAccountsCollection<ResetDepartmentAccountSnapshot>(db)
      .find(
        { worldId, countryId, externallySettled: false },
        {
          projection: {
            departmentId: 1,
            countryId: 1,
            familyAnnualDemand: 1,
            lastAuthorityPaid: 1,
          },
        }
      )
      .toArray(),
    resetLawProgramsCollection<CurrentNationalLawProgram>(db)
      .find(
        { worldId, country: countryId, scope: "national" },
        { projection: { country: 1, scope: 1, familyId: 1, choice: 1, fundingAccountId: 1 } }
      )
      .toArray(),
  ]);
  return accounts
    .map((account) => {
      let discretionaryDemand = 0;
      for (const [familyId, amount] of Object.entries(account.familyAnnualDemand)) {
        if (activeDepartmentProgramFundingControl(account, familyId, programs) === "adjustable")
          discretionaryDemand += amount;
      }
      return {
        departmentId: account.departmentId,
        name:
          DEPARTMENT_DEFINITIONS.find((item) => item.id === account.departmentId)?.canonicalName ??
          account.departmentId,
        discretionaryDemand,
        lastAuthorityPaid: account.lastAuthorityPaid ?? 0,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

async function getBudgetVote(db: Db, budget: NationalAnnualBudget | null) {
  return budget
    ? billsCollection(db).findOne({ _id: budget.billId }, { projection: { status: 1 } })
    : null;
}

export async function readNationalAnnualBudget(
  db: Db,
  countryId: AnnualAppropriationCountry,
  characterId?: ObjectId
) {
  const state = await getGameState(db);
  const world = annualBudgetWorld(state, countryId);
  if (!world) return null;
  const [budget, author, departments, enacted] = await Promise.all([
    annualBudgetsCollection(db).findOne({
      _id: budgetId(world.worldId, countryId, world.fiscalYear),
    }),
    characterId ? getAuthor(db, countryId, state?.preset) : null,
    departmentRoster(db, countryId, world.worldId),
    findEnactedAnnualBudget(
      db,
      world.worldId,
      countryId,
      world.fiscalYear,
      (state?.currentTurn ?? 0) + 1
    ),
  ]);
  const bill = await getBudgetVote(db, budget);
  return {
    fiscalYear: world.fiscalYear,
    enforcement: await resolveAnnualAppropriationsEnforcement(db),
    canTable: Boolean(
      characterId &&
      author?.characterId?.equals(characterId) &&
      (!budget || (budget.status === "tabled" && bill && REPLACEABLE_STATUSES.has(bill.status)))
    ),
    departments,
    proposal:
      budget && bill
        ? { billId: bill._id.toString(), status: bill.status, limits: budget.limits }
        : null,
    currentAuthority: enacted ? { fiscalYear: enacted.fiscalYear, limits: enacted.limits } : null,
  };
}

export async function tableNationalAnnualBudget(
  db: Db,
  countryId: AnnualAppropriationCountry,
  character: Character,
  fiscalYear: number,
  limits: DepartmentAppropriation[]
) {
  try {
    return await withAtomicStatusResult(db, async (db) => {
      const state = await getGameState(db);
      const world = annualBudgetWorld(state, countryId);
      if (!state || !world)
        return {
          status: 404,
          body: { error: "Annual appropriations are unavailable in this world." },
        };
      if (fiscalYear !== world.fiscalYear) {
        return {
          status: 409,
          body: { error: "The fiscal year changed. Reload the annual budget." },
        };
      }
      const currentTurn = state.currentTurn;
      const fence = await gameStateCollection(db).updateOne(
        {
          _id: "current",
          currentTurn,
          resetWorldId: world.worldId,
          isProcessing: { $ne: true },
          processingTargetTurn: null,
        },
        { $inc: { annualBudgetRevision: 1 } }
      );
      if (!fence.matchedCount)
        return { status: 409, body: { error: "Wait for the current turn to finish." } };
      const author = await getAuthor(db, countryId, state.preset);
      if (!author.characterId?.equals(character._id))
        return {
          status: 403,
          body: { error: "Only the current budget author can table the bill." },
        };
      const _id = budgetId(world.worldId, countryId, world.fiscalYear);
      const existing = await annualBudgetsCollection(db).findOne({ _id });
      const vote = await getBudgetVote(db, existing);
      if (
        existing &&
        (existing.status === "enacted" || !vote || !REPLACEABLE_STATUSES.has(vote.status))
      ) {
        return {
          status: 409,
          body: {
            error: "A budget for this fiscal year is already before the legislature or enacted.",
          },
        };
      }
      const departments = await departmentRoster(db, countryId, world.worldId);
      const adjustable = new Set(
        departments
          .filter((department) => department.discretionaryDemand > 0)
          .map((department) => department.departmentId)
      );
      if (
        new Set(limits.map((limit) => limit.departmentId)).size !== limits.length ||
        limits.some((limit) => !adjustable.has(limit.departmentId))
      ) {
        return {
          status: 400,
          body: {
            error: "Each limit must apply once to a department with discretionary spending.",
          },
        };
      }
      const now = new Date();
      const { config } = await loadRuntimeCountryOffices(db, countryId, state.preset);
      const chamber = config.legislature.lowerChamber.key;
      const isUS = countryId === COUNTRY_CONFIGS.US.id;
      const names = new Map(departments.map(({ departmentId, name }) => [departmentId, name]));
      const billId = new ObjectId();
      const budget: NationalAnnualBudget = {
        _id,
        ...world,
        countryId,
        limits,
        billId,
        status: "tabled",
        ...(author.government
          ? {
              governmentFormedAt: author.government.formedAt,
              governmentFormedTurn: author.government.formedTurn,
            }
          : {}),
      };
      await annualBudgetsCollection(db).replaceOne({ _id }, budget, { upsert: true });
      const bill: Omit<Bill, "_id"> & { _id: ObjectId } = {
        _id: billId,
        countryId,
        stateId: getNationalDocId(countryId),
        title: `Annual Budget ${world.fiscalYear}`,
        summary: `Discretionary departmental appropriations for fiscal year ${world.fiscalYear}.`,
        fullText: limits
          .map(
            ({ departmentId, discretionaryLimit }) =>
              `${names.get(departmentId)}: ${discretionaryLimit.toLocaleString("en-US")} in annual local currency`
          )
          .join("\n"),
        originChamber: chamber,
        currentChamber: chamber,
        sponsorId: character._id,
        sponsorName: character.name,
        sponsorParty: character.party ?? undefined,
        status: isUS ? "proposed" : "active",
        ...(isUS
          ? { floorLeadershipGate: true }
          : {
              votingStartedAt: now,
              votingEndsAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
              votingEndsOnTurn: currentTurn + 24,
            }),
        category: "budget",
        budgetFiscalYear: world.fiscalYear,
        votesFor: 0,
        votesAgainst: 0,
        votesAbstain: 0,
        votes: {},
        proposedAt: now,
        proposedTurn: currentTurn,
        createdAt: now,
        updatedAt: now,
      };
      await insertOpenBill(db, bill);
      return { status: 201, body: { billId: billId.toString() } };
    });
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) {
      return { status: 409, body: { error: "The annual budget changed. Please refresh." } };
    }
    throw error;
  }
}

export async function resolveCanadianBudgetDefeat(db: Db, bill: Bill, now: Date) {
  const countryId = bill.countryId;
  if (
    bill.budgetFiscalYear == null ||
    !countryId ||
    countryId !== COUNTRY_CONFIGS.CA.id ||
    !isAnnualAppropriationCountry(countryId) ||
    !(await resolveAnnualAppropriationsEnforcement(db))
  )
    return;
  const budget = await annualBudgetsCollection(db).findOne({
    billId: bill._id,
    countryId,
    fiscalYear: bill.budgetFiscalYear,
    status: "tabled",
  });
  if (!budget?.governmentFormedAt) return;
  const government = await getGovernmentFormationsCollection(db).findOneAndUpdate(
    {
      _id: COUNTRY_CONFIGS.CA.id,
      status: "formed",
      formedAt: budget.governmentFormedAt,
      formedTurn: budget.governmentFormedTurn,
    },
    { $inc: { billConfidenceRevision: 1 } }
  );
  if (!government) return;
  const { unformGovernmentAndVacatePM } = await import("@/lib/turn/parliamentaryGovernment");
  await unformGovernmentAndVacatePM(db, COUNTRY_CONFIGS.CA.id, now, { reason: "no-confidence" });
}

async function computeOmnibusDepartmentLimits(
  db: Db,
  worldId: string,
  countryId: AnnualAppropriationCountry,
  fiscalYear: number,
  currentTurn: number,
  supplyPlan: Pick<SupplyPlan, "kind" | "lines" | "cancelledPrograms">
): Promise<DepartmentAppropriation[]> {
  const [accounts, programs, prior] = await Promise.all([
    resetDepartmentAccountsCollection<ResetDepartmentAccountSnapshot>(db)
      .find(
        { worldId, countryId, externallySettled: false },
        {
          projection: {
            departmentId: 1,
            countryId: 1,
            externallySettled: 1,
            familyAnnualDemand: 1,
          },
        }
      )
      .toArray(),
    resetLawProgramsCollection<CurrentNationalLawProgram>(db)
      .find(
        { worldId, country: countryId, scope: "national" },
        { projection: { country: 1, scope: 1, familyId: 1, choice: 1, fundingAccountId: 1 } }
      )
      .toArray(),
    supplyPlan.kind === "continuation"
      ? findEnactedAnnualBudget(db, worldId, countryId, fiscalYear, currentTurn + 1)
      : Promise.resolve(null),
  ]);
  return deriveDepartmentAppropriationsFromSupplyPlan(
    accounts,
    (account, familyId) => activeDepartmentProgramFundingControl(account, familyId, programs),
    supplyPlan,
    prior?.limits
  );
}

/**
 * Register a tabled `annualBudgets` record when the omnibus workbench files a
 * budget bill for an annual-appropriation country (US or CA) in a Cabinet v2
 * world. Keeping one canonical `annualBudgets` record ensures forecasting,
 * treasury claims, department payments, rollover, and Canadian defeat
 * confidence all share one source of truth.
 */
export async function registerAnnualBudgetForOmnibusBill(
  db: Db,
  input: {
    countryId: string;
    gameState: GameState | null;
    billId: ObjectId;
    supplyPlan: Pick<SupplyPlan, "kind" | "lines" | "cancelledPrograms">;
  }
): Promise<
  | { ok: true; fiscalYear?: number; limits?: DepartmentAppropriation[] }
  | { ok: false; status: number; error: string }
> {
  if (!isAnnualAppropriationCountry(input.countryId)) {
    return { ok: true };
  }
  const world = annualBudgetWorld(input.gameState, input.countryId);
  if (!world) return { ok: true };

  const _id = budgetId(world.worldId, input.countryId, world.fiscalYear);
  const existing = await annualBudgetsCollection(db).findOne({ _id });
  const vote = await getBudgetVote(db, existing);
  if (
    existing &&
    (existing.status === "enacted" || !vote || !REPLACEABLE_STATUSES.has(vote.status))
  ) {
    return {
      ok: false,
      status: 409,
      error: "A budget for this fiscal year is already before the legislature or enacted.",
    };
  }

  const currentTurn = input.gameState?.currentTurn ?? 0;
  const [limits, government] = await Promise.all([
    computeOmnibusDepartmentLimits(
      db,
      world.worldId,
      input.countryId,
      world.fiscalYear,
      currentTurn,
      input.supplyPlan
    ),
    input.countryId === COUNTRY_CONFIGS.US.id
      ? Promise.resolve(null)
      : getGovernmentFormationsCollection(db).findOne(
          { _id: input.countryId, status: "formed" },
          { projection: { formedAt: 1, formedTurn: 1 } }
        ),
  ]);

  const budget: NationalAnnualBudget = {
    _id,
    ...world,
    countryId: input.countryId,
    limits,
    billId: input.billId,
    status: "tabled",
    ...(government
      ? {
          governmentFormedAt: government.formedAt,
          governmentFormedTurn: government.formedTurn,
        }
      : {}),
  };
  await annualBudgetsCollection(db).replaceOne({ _id }, budget, { upsert: true });
  return { ok: true, fiscalYear: world.fiscalYear, limits };
}

/**
 * Keep a tabled `annualBudgets` record synchronized whenever a chamber floor
 * amendment updates an annual-appropriation country's omnibus spending plan.
 */
export async function syncAnnualBudgetLimitsForAmendedOmnibusBill(
  db: Db,
  input: {
    countryId: string;
    billId: ObjectId;
    fiscalYear: number;
    supplyPlan: Pick<SupplyPlan, "kind" | "lines" | "cancelledPrograms">;
  }
): Promise<void> {
  if (!isAnnualAppropriationCountry(input.countryId)) return;
  const state = await getGameState(db);
  const world = annualBudgetWorld(state, input.countryId);
  if (!world) return;
  const limits = await computeOmnibusDepartmentLimits(
    db,
    world.worldId,
    input.countryId,
    input.fiscalYear,
    state?.currentTurn ?? 0,
    input.supplyPlan
  );
  await annualBudgetsCollection(db).updateOne(
    {
      billId: input.billId,
      countryId: input.countryId,
      fiscalYear: input.fiscalYear,
      status: "tabled",
    },
    { $set: { limits } }
  );
}
