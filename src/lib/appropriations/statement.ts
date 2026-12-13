import type { Db } from "mongodb";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { COUNTRY_CONFIGS, getCountryConfig } from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import { calculateFiscalYearForCountry } from "@/lib/countrySystems/fiscalCalendar";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { resetDepartmentAccountsCollection } from "@/lib/db/repositories/resetDepartmentAccounts";
import { resetDepartmentContinuityCollection } from "@/lib/db/repositories/resetDepartmentContinuity";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import type {
  ResetDepartmentAccountSnapshot,
  ResetDepartmentContinuitySnapshot,
} from "@/lib/resetFinance/rules/liveDepartmentAccount";
import type { ResetLawProgramDocument } from "@/lib/resetLegislation/program";
import { resetLawFamilyById } from "@/lib/resetLegislation/catalog";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { isResetV2Country, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { resolveAppropriationsStartTurn } from "./runtimeFlag";
import {
  resolveCountryCycleAnchorTurn,
  resolveNationalBudgetProfile,
  usesNationalOmnibus,
} from "./rules/countryBudgetProfile";
import type { SupplyScope } from "./programs";
import {
  cycleAnchorContextFromGameState,
  getCycleAnchors,
} from "@/lib/elections/cycleAnchorContext";
import { combinedEconomicEscalationRate, type SupplyPlan } from "./rules";
import {
  buildSupplyStatement,
  projectSupplyStatement,
  type StatementProgram,
  type SupplyStatement,
} from "./rules/statement";
import type { SupplyBudgetLine } from "./rules/programFunding";
import {
  nationalStatementBook,
  regionalStatementBook,
  stateStatementBook,
} from "./rules/statementBooks";
import { departmentStatementBook } from "./rules/statementDepartment";

export interface SupplyStatementRequest {
  scope: SupplyScope;
  turn: number;
  plan?: SupplyPlan;
  programs?: readonly StatementProgram[];
  fallbackSupplyPrograms?: readonly SupplyBudgetLine[];
}

export async function loadSupplyStatements(
  db: Db,
  requests: readonly SupplyStatementRequest[]
): Promise<SupplyStatement[]> {
  if (!requests.length) return [];
  const countries = [...new Set(requests.map((r) => r.scope.countryId))];
  const regionIds = [
    ...new Set(requests.flatMap((r) => (r.scope.stateId ? [r.scope.stateId] : []))),
  ];
  const [game, national, states, regions] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          resetWorldId: 1,
          currentTurn: 1,
          currentYear: 1,
          resetVersionSeeds: 1,
          preset: 1,
          cabinetSystemVersion: 1,
          legislationSystemVersion: 1,
          metricsSystemVersion: 1,
          startingYear: 1,
          preIterationTurns: 1,
          preIteration: 1,
        },
      }
    ),
    federalBudgetCollection(db)
      .find(
        { _id: { $in: countries.map(getNationalBudgetId) } },
        {
          projection: {
            countryId: 1,
            spending: 1,
            fiscalYear: 1,
            legislativeSupply: 1,
            currencyCode: 1,
            "economicFactors.gdpGrowth": 1,
            "economicFactors.inflationRate": 1,
            financialCrisisAusterityUntilTurn: 1,
            financialCrisisAusterityBaseSpending: 1,
          },
        }
      )
      .toArray(),
    regionIds.length
      ? stateBudgetsCollection(db)
          .find(
            { _id: { $in: regionIds } },
            {
              projection: {
                countryId: 1,
                fiscalYear: 1,
                spending: 1,
                authorizedSpending: 1,
                "financing.annualInterest": 1,
                regionalProgramSettlements: 1,
                legislativeSupply: 1,
              },
            }
          )
          .toArray()
      : [],
    regionIds.length
      ? regionalBudgetsCollection(db)
          .find(
            { _id: { $in: regionIds }, countryId: { $in: countries } },
            {
              projection: {
                countryId: 1,
                enactedBillCosts: 1,
                interestPayments: 1,
                "financing.annualInterest": 1,
                subsidyCosts: 1,
                programSettlements: 1,
                legislativeSupply: 1,
              },
            }
          )
          .toArray()
      : [],
  ]);
  const cabinetCountries = [
    ...new Set(
      requests.flatMap(({ scope }) =>
        !scope.stateId &&
        game?.resetWorldId &&
        isResetV2Country(scope.countryId) &&
        resetSystemVersionsForCountry(game, RESET_V2_READY, scope.countryId).cabinet === "v2"
          ? [scope.countryId]
          : []
      )
    ),
  ];
  const worldId = game?.resetWorldId;
  const [accounts, reserves, laws] =
    worldId && cabinetCountries.length
      ? await Promise.all([
          resetDepartmentAccountsCollection<ResetDepartmentAccountSnapshot>(db)
            .find(
              { worldId, countryId: { $in: cabinetCountries } },
              {
                projection: {
                  countryId: 1,
                  departmentId: 1,
                  externallySettled: 1,
                  familyAnnualDemand: 1,
                  annualAuthority: 1,
                  grantReservation: 1,
                },
              }
            )
            .toArray(),
          resetDepartmentContinuityCollection<ResetDepartmentContinuitySnapshot>(db)
            .find(
              { worldId, countryId: { $in: cabinetCountries } },
              {
                projection: {
                  countryId: 1,
                  annualAuthority: 1,
                  grantReservation: 1,
                },
              }
            )
            .toArray(),
          resetLawProgramsCollection<ResetLawProgramDocument>(db)
            .find(
              {
                worldId,
                country: { $in: cabinetCountries },
                scope: "national",
                effectiveTurn: { $lte: Math.max(...requests.map((r) => r.turn)) },
              },
              {
                projection: {
                  country: 1,
                  scope: 1,
                  familyId: 1,
                  choice: 1,
                  fundingAccountId: 1,
                  effectiveTurn: 1,
                  titleSnapshot: 1,
                },
              }
            )
            .toArray(),
        ])
      : [[], [], []];
  const nationalById = new Map(national.map((b) => [b._id, b]));
  const stateById = new Map(
    states.map((b) => [(b.countryId ?? COUNTRY_CONFIGS.US.id) + ":" + b._id, b])
  );
  const regionById = new Map(regions.map((b) => [b.countryId + ":" + b._id, b]));
  const startTurn = await resolveAppropriationsStartTurn(db);
  const cycleAnchors = getCycleAnchors(cycleAnchorContextFromGameState(game));
  const statements = requests.map(({ scope, turn, programs, fallbackSupplyPrograms }) => {
    const { countryId, stateId } = scope;
    const row = nationalById.get(getNationalBudgetId(countryId));
    const federal = !row?.countryId || row.countryId === countryId ? row : undefined;
    const region = stateId ? regionById.get(countryId + ":" + stateId) : undefined;
    const state = stateId ? stateById.get(countryId + ":" + stateId) : undefined;
    const rawSpending =
      federal?.financialCrisisAusterityUntilTurn !== undefined &&
      turn >= federal.financialCrisisAusterityUntilTurn
        ? (federal.financialCrisisAusterityBaseSpending ?? federal.spending)
        : federal?.spending;
    const spending =
      rawSpending &&
      !rawSpending.supplyPrograms?.length &&
      fallbackSupplyPrograms &&
      fallbackSupplyPrograms.length > 0
        ? { ...rawSpending, supplyPrograms: [...fallbackSupplyPrograms] }
        : rawSpending;
    const book = region
      ? regionalStatementBook(region)
      : stateId
        ? stateStatementBook(state)
        : cabinetCountries.some((c) => c === countryId)
          ? departmentStatementBook(
              spending,
              accounts.filter((a) => a.countryId === countryId),
              reserves.find((r) => r.countryId === countryId),
              laws.filter((l) => l.country === countryId && l.effectiveTurn <= turn)
            )
          : nationalStatementBook(spending, usesNationalOmnibus(scope) ? countryId : false);
    const yearAt = (t: number) => Math.floor((Math.max(1, t) - 1) / TURNS_PER_YEAR);
    const fiscalYear =
      typeof game?.currentYear === "number"
        ? calculateFiscalYearForCountry(
            countryId,
            game.currentYear + yearAt(turn) - yearAt(game.currentTurn ?? turn),
            turn
          )
        : (state?.fiscalYear ?? federal?.fiscalYear ?? null);
    const nationalOmnibus = usesNationalOmnibus(scope);
    const profile = nationalOmnibus
      ? resolveNationalBudgetProfile(countryId, getCountryConfig(countryId, game?.preset))
      : null;
    const presidentialAnchorTurn = nationalOmnibus
      ? (federal?.legislativeSupply?.presidentialAnchorTurn ??
        resolveCountryCycleAnchorTurn(countryId, cycleAnchors))
      : undefined;
    const electionCycleTurns = nationalOmnibus
      ? (federal?.legislativeSupply?.electionCycleTurns ?? profile?.electionCycleTurns)
      : undefined;
    const economicEscalationRate = nationalOmnibus
      ? combinedEconomicEscalationRate(
          federal?.economicFactors?.gdpGrowth,
          federal?.economicFactors?.inflationRate
        )
      : undefined;
    return buildSupplyStatement({
      book,
      programs,
      turn,
      startTurn,
      fiscalStart: COUNTRY_CONFIGS[countryId].fiscalYearStartTurnInYear,
      fiscalYear,
      presidentialAnchorTurn,
      electionCycleTurns,
      economicEscalationRate,
      currencyCode:
        resolveCountryCurrencyCode({ countryId, currencyCode: federal?.currencyCode }) ?? "XXX",
      state: stateId
        ? region
          ? region.legislativeSupply
          : state?.legislativeSupply
        : federal?.legislativeSupply,
    });
  });
  const needsNames = new Set<string>();
  for (const [i, s] of statements.entries()) {
    const known = new Set(requests[i].programs?.map((p) => p.programId));
    for (const line of s.lines) {
      if (
        s.basis !== "department-authority" &&
        line.source === "program" &&
        line.programId &&
        !known.has(line.programId)
      )
        needsNames.add(line.programId);
    }
  }
  const [enactments, names] = needsNames.size
    ? await Promise.all([
        enactedLawsCollection(db)
          .find(
            {
              legislationTypeId: { $in: [...needsNames] },
              repealedAt: { $exists: false },
              $or: [{ countryId: { $in: countries } }, { countryId: { $exists: false } }],
            },
            {
              projection: {
                countryId: 1,
                stateId: 1,
                scope: 1,
                legislationTypeId: 1,
                title: 1,
                enactedAt: 1,
              },
            }
          )
          .sort({ enactedAt: -1 })
          .toArray(),
        legislationTypesCollection(db)
          .find({ _id: { $in: [...needsNames] } }, { projection: { name: 1 } })
          .toArray(),
      ])
    : [[], []];
  const lawTitles = new Map<string, string>();
  for (const law of enactments) {
    const key = JSON.stringify([
      law.countryId ?? COUNTRY_CONFIGS.US.id,
      law.scope === "state" ? law.stateId : null,
      law.legislationTypeId,
    ]);
    if (law.title && !lawTitles.has(key)) lawTitles.set(key, law.title);
  }
  const titleById = new Map(names.map((t) => [t._id, t.name]));
  return statements.map((s, i) => {
    const known = new Set(requests[i].programs?.map((p) => p.programId));
    for (const line of s.lines) {
      if (
        s.basis !== "department-authority" &&
        line.source === "program" &&
        line.programId &&
        !known.has(line.programId)
      )
        line.title =
          lawTitles.get(
            JSON.stringify([
              requests[i].scope.countryId,
              requests[i].scope.stateId ?? null,
              line.programId,
            ])
          ) ??
          titleById.get(line.programId) ??
          resetLawFamilyById(line.programId)?.title ??
          line.title;
    }
    const plan = requests[i].plan;
    return plan ? projectSupplyStatement(s, plan) : s;
  });
}

export async function loadSupplyStatement(
  db: Db,
  scope: SupplyScope,
  turn: number,
  plan?: SupplyPlan,
  programs?: readonly StatementProgram[],
  fallbackSupplyPrograms?: readonly SupplyBudgetLine[]
): Promise<SupplyStatement> {
  const [statement] = await loadSupplyStatements(db, [
    { scope, turn, plan, programs, fallbackSupplyPrograms },
  ]);
  return statement;
}
