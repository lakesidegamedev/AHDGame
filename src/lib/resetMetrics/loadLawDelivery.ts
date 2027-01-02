/** Existing and replacement statutes use actual funded delivery, loaded in bounded batches. */
import type { Db } from "mongodb";
import type { ResetLawProgramDocument } from "@/lib/resetLegislation/program";
import type { ResetLawOpeningBoard } from "@/lib/resetLegislation/rules/openingBoard";
import type { ResetDepartmentAccountSnapshot } from "@/lib/resetFinance/rules/liveDepartmentAccount";
import { resetLawFamilies } from "@/lib/resetLegislation/catalog";
import { familyMetricEffects } from "@/lib/resetLegislation/rules/familyMetricEffects";
import { isResetV2Country } from "@/lib/resetVersions/rules";
import { openingMetricPrograms } from "@/lib/metricEngine/rules/povertyOpening";
import {
  hasCurrentLawSettlement,
  type MetricLawProgram,
  type MetricLawSettlement,
} from "./rules/lawDelivery";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import { resetDepartmentAccountsCollection } from "@/lib/db/repositories/resetDepartmentAccounts";
import { resetLawOpeningBoardsCollection } from "@/lib/db/repositories/resetLawOpeningBoards";

const familyById = new Map(resetLawFamilies.map((family) => [family.id, family]));

/**
 * A region keeps its program settlements in one ledger: the dedicated regional
 * budget when it holds rows, otherwise the state budget. Canada's provinces, for
 * example, settle provincial programs in `stateBudgets.regionalProgramSettlements`.
 */
export function pickRegionalProgramSettlements<T>(
  regional: { programSettlements?: Record<string, T> } | null | undefined,
  state: { regionalProgramSettlements?: Record<string, T> } | null | undefined
): Record<string, T> | undefined {
  const dedicated = regional?.programSettlements;
  if (dedicated && Object.keys(dedicated).length > 0) return dedicated;
  return state?.regionalProgramSettlements ?? dedicated;
}

export async function loadMetricLawDelivery(
  db: Db,
  input: {
    worldId: string;
    turn: number;
    regions: readonly { _id: string; countryId: string }[];
    countryIds?: readonly string[];
  }
): Promise<{
  programs: MetricLawProgram[];
  opening: MetricLawProgram[];
  settlements: Map<string, MetricLawSettlement>;
}> {
  const { worldId, turn, regions } = input;
  const empty = { programs: [], opening: [], settlements: new Map<string, MetricLawSettlement>() };
  if (!worldId) return empty;
  const countries = [
    ...new Set(input.countryIds ?? regions.map((region) => region.countryId)),
  ].filter(isResetV2Country);
  if (!countries.length) return empty;
  const regionIds = [...new Set(regions.map((r) => r._id))];
  const [replacements, accounts, boards, regional, states] = await Promise.all([
    resetLawProgramsCollection<ResetLawProgramDocument>(db)
      .find(
        { worldId, country: { $in: countries }, effectiveTurn: { $lte: turn } },
        {
          projection: {
            _id: 1,
            country: 1,
            scope: 1,
            regionId: 1,
            familyId: 1,
            fundingAccountId: 1,
            effectiveTurn: 1,
            choice: 1,
            annualAgencyAllocation: 1,
            primaryMetricEffects: 1,
          },
        }
      )
      .toArray(),
    resetDepartmentAccountsCollection<ResetDepartmentAccountSnapshot>(db)
      .find(
        { worldId, countryId: { $in: countries } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            accruedThroughTurn: 1,
            familyAnnualDemand: 1,
            lastProgramDelivery: 1,
            externallySettled: 1,
          },
        }
      )
      .toArray(),
    resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db)
      .find(
        { worldId, countryId: { $in: countries } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            scope: 1,
            regionId: 1,
            sourceTurn: 1,
            ...Object.fromEntries(
              resetLawFamilies.flatMap((f) =>
                [
                  "status",
                  "sourceComponents.sourceId",
                  "sourceComponents.optionIndex",
                  "sourceComponents.annualBooked",
                ].map((field) => [`references.${f.id}.${field}`, 1])
              )
            ),
          },
        }
      )
      .toArray(),
    regionIds.length
      ? regionalBudgetsCollection(db)
          .find(
            { _id: { $in: regionIds }, countryId: { $in: countries } },
            { projection: { _id: 1, countryId: 1, programSettlements: 1 } }
          )
          .toArray()
      : Promise.resolve([]),
    regionIds.length
      ? stateBudgetsCollection(db)
          .find(
            { _id: { $in: regionIds }, countryId: { $in: countries } },
            { projection: { _id: 1, countryId: 1, regionalProgramSettlements: 1 } }
          )
          .toArray()
      : Promise.resolve([]),
  ]);
  // A program carries the strengths it was signed with. Read the current ones, so
  // a law already in force and its opening law are always measured alike.
  const active = replacements
    .filter((p) => p.effectiveTurn <= turn && countries.includes(p.country))
    .map((program) => {
      const family = familyById.get(program.familyId);
      const effects = family && familyMetricEffects(family, program.choice);
      return effects ? { ...program, primaryMetricEffects: effects } : program;
    });
  const familyIds = resetLawFamilies.map((family) => family.id);
  const opening = openingMetricPrograms({ worldId, boards, replacements: [], accounts, familyIds });
  const inherited = openingMetricPrograms({
    worldId,
    boards,
    replacements: active,
    accounts,
    familyIds,
  });
  const programs: MetricLawProgram[] = [...active, ...inherited];
  const byAccount = new Map(accounts.map((account) => [account._id, account]));
  const byRegion = new Map<
    string,
    {
      countryId?: string;
      settlements: Record<string, MetricLawSettlement & { fundedAmount?: number }>;
    }
  >();
  const regionalByRegion = new Map(regional.map((row) => [String(row._id), row]));
  const stateByRegion = new Map(states.map((row) => [String(row._id), row]));
  for (const id of new Set([...regionalByRegion.keys(), ...stateByRegion.keys()])) {
    const regionalRow = regionalByRegion.get(id);
    const stateRow = stateByRegion.get(id);
    byRegion.set(id, {
      countryId: regionalRow?.countryId ?? stateRow?.countryId,
      settlements: pickRegionalProgramSettlements(regionalRow, stateRow) ?? {},
    });
  }
  const settlements = new Map<string, MetricLawSettlement>();
  for (const program of programs) {
    if (program.scope === "national") {
      const account = byAccount.get(program.fundingAccountId);
      if (account?.countryId !== program.country) continue;
      const family = account.lastProgramDelivery?.[program.familyId];
      // External settlement is explicit evidence, never a missing-data default.
      if (family || (account.externallySettled && account.accruedThroughTurn === turn)) {
        settlements.set(program._id, {
          implementationFactor: family?.implementationFactor ?? 1,
          lastSettledTurn: account.accruedThroughTurn,
          // Externally settled readiness is not evidence of a cash payment.
          ...(family && {
            outlaid: family.outlaid,
            ...(family.metricEffectMultiplier !== undefined && {
              metricEffectMultiplier: family.metricEffectMultiplier,
            }),
            paymentKey: `national:${worldId}:${account._id}:${program.familyId}:${account.accruedThroughTurn}`,
          }),
        });
      }
    } else if (program.regionId) {
      const budget = byRegion.get(program.regionId);
      if (budget?.countryId !== program.country) continue;
      const matches = Object.entries(budget.settlements).filter(
        ([id, row]) =>
          (program.settlementLawId
            ? row.legislationTypeId === program.settlementLawId
            : id === program._id) && hasCurrentLawSettlement(program, row, turn)
      );
      // A stale first entry must not hide a current receipt. Multiple current
      // matches are ambiguous and must not silently choose one or double pay.
      if (matches.length === 1) {
        const [id, paid] = matches[0]!;
        settlements.set(program._id, {
          ...paid,
          // These settlements allocate ANNUAL regional spending, even when the
          // budget is reevaluated every turn. They do not prove a daily payout.
          outlaid: undefined,
          paymentKey: undefined,
          fundedAnnualAmount: paid.fundedAmount,
          fundingKey: `regional:${worldId}:${program.country}:${program.regionId}:${id}:${paid.lastSettledTurn}`,
        });
      }
    }
  }
  return { programs, opening, settlements };
}
