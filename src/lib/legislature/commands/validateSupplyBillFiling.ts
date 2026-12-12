import type { Db } from "mongodb";
import {
  resolveAppropriationsStartTurn,
  resolveUniversalTaxesEnabled,
} from "@/lib/appropriations/runtimeFlag";
import { isUniversalTaxKey } from "@/lib/budget/rules/universalTaxes";
import { validateDocketPlan, type SupplyPlan } from "@/lib/appropriations/rules";
import type { CountryId } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import {
  resolveNationalBudgetProfile,
  usesNationalOmnibus,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import { projectSupplyStatement, type SupplyStatement } from "@/lib/appropriations/rules/statement";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { FiledSupplyPlan } from "@/lib/db/types/legislation";
import { getLaw, isLawFileable } from "@/lib/politicalLegislation/catalog";
import type { LegislatureCommandResult } from "./types";

interface SupplyFiling {
  category?: string;
  supplyPlan?: SupplyPlan;
  provisions?: unknown[];
  legislationTypeId?: string;
  effectDirection?: number;
}

export async function validateSupplyBillFiling(
  db: Db,
  scope: { countryId: CountryId; stateId?: string },
  turn: number,
  input: SupplyFiling
): Promise<
  | { ok: true; filing?: { supplyPlan: FiledSupplyPlan; supplyStatement: SupplyStatement } }
  | { ok: false; response: LegislatureCommandResult }
> {
  const reject = (status: number, error: string) => ({
    ok: false as const,
    response: { status, body: { error } },
  });
  if (input.category !== "appropriations") {
    return input.supplyPlan === undefined
      ? { ok: true }
      : reject(400, "Funding plans require an appropriations bill.");
  }
  const startTurn = await resolveAppropriationsStartTurn(db);
  if (startTurn === null || turn < startTurn)
    return reject(409, "The appropriations process has not opened.");
  if (
    !input.supplyPlan ||
    input.provisions?.length ||
    input.legislationTypeId !== undefined ||
    input.effectDirection !== undefined
  ) {
    return reject(
      400,
      "An appropriations bill must contain one funding plan and no other provisions or amendments."
    );
  }

  const isNationalOmnibus = usesNationalOmnibus(scope);
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentYear: 1, preset: 1 } }
  );
  const profile = isNationalOmnibus
    ? resolveNationalBudgetProfile(
        scope.countryId,
        (await loadRuntimeCountryOffices(db, scope.countryId, game?.preset)).config
      )
    : null;

  if (isNationalOmnibus && profile) {
    if (input.supplyPlan.packageId !== undefined)
      return reject(
        400,
        `${profile.cosmetic.workbenchTitle} must be filed as a single budget bill.`
      );
    if (input.supplyPlan.kind !== "omnibus" && input.supplyPlan.kind !== "continuation")
      return reject(
        400,
        `National budgets must be filed as a ${profile.cosmetic.measureLabel} or an interim supply resolution.`
      );
  } else {
    if (input.supplyPlan.packageId !== undefined)
      return reject(400, "Separate appropriations packages are not supported.");
    if (input.supplyPlan.kind === "omnibus")
      return reject(400, "Multi-year omnibus budget bills are enabled for national budgets only.");
  }

  const normalizedPlan: SupplyPlan =
    input.supplyPlan.kind === "omnibus" && profile
      ? {
          periodStart: input.supplyPlan.periodStart,
          kind: "omnibus",
          durationYears: input.supplyPlan.durationYears ?? profile.durationYears,
          escalation: input.supplyPlan.escalation ?? { mode: "none" },
          lines: input.supplyPlan.lines,
          ...(input.supplyPlan.taxChanges?.length
            ? { taxChanges: input.supplyPlan.taxChanges }
            : {}),
          ...(input.supplyPlan.cancelledPrograms?.length
            ? { cancelledPrograms: input.supplyPlan.cancelledPrograms }
            : {}),
          ...(input.supplyPlan.startedPrograms?.length
            ? { startedPrograms: input.supplyPlan.startedPrograms }
            : {}),
          ...(input.supplyPlan.subsidyChanges?.length
            ? { subsidyChanges: input.supplyPlan.subsidyChanges }
            : {}),
        }
      : input.supplyPlan;

  const [{ loadSupplyDocket, SupplyDocketUnavailable }, { resolveFallbackNationalSupplyPrograms }] =
    await Promise.all([
      import("@/lib/appropriations/service"),
      import("@/lib/appropriations/fallbackSupplyPrograms"),
    ]);
  try {
    const fallbackSupplyPrograms = await resolveFallbackNationalSupplyPrograms(db, scope);
    const docket = fallbackSupplyPrograms
      ? await loadSupplyDocket(db, scope, turn, fallbackSupplyPrograms)
      : await loadSupplyDocket(db, scope, turn);
    const error = validateDocketPlan(normalizedPlan, {
      ...docket,
      ...(profile ? { expectedDurationYears: profile.durationYears } : {}),
    });
    if (error) return reject(400, error);

    if (normalizedPlan.taxChanges?.length) {
      const universalActive = await resolveUniversalTaxesEnabled(db);
      if (!universalActive) {
        const blocked = normalizedPlan.taxChanges.find(
          (change) =>
            isUniversalTaxKey(change.taxType) &&
            change.taxType !== "exciseDuty" &&
            change.taxType !== "stampDuty"
        );
        if (blocked) {
          return reject(
            409,
            "Universal tax suite changes cannot be filed while the universal tax suite gate is off."
          );
        }
      }
    }

    let enrichedStarts = normalizedPlan.startedPrograms;
    if (normalizedPlan.startedPrograms?.length) {
      const currentYear = game?.currentYear ?? new Date().getFullYear();
      const validatedStarts = [];
      for (const start of normalizedPlan.startedPrograms) {
        const law = getLaw(start.programId);
        if (!law || law.countryId !== scope.countryId || law.kind === "tax" || !law.levels) {
          return reject(400, `Unknown national program to start: ${start.programId}.`);
        }
        if (law.allowedScope === "regional") {
          return reject(
            400,
            `${law.title} is a regional program and cannot be started in a national budget bill.`
          );
        }
        if (!isLawFileable(law, currentYear)) {
          return reject(400, `${law.title} is not eligible to be enacted in ${currentYear}.`);
        }
        if (!law.levels[start.level]) {
          return reject(400, `Invalid statutory tier Level ${start.level} for ${law.title}.`);
        }
        validatedStarts.push({
          ...start,
          title: law.title,
        });
      }
      enrichedStarts = validatedStarts;
    }

    const titles = new Map(docket.programs.map((program) => [program.programId, program.title]));
    return {
      ok: true,
      filing: {
        supplyStatement: projectSupplyStatement(docket.statement, normalizedPlan),
        supplyPlan: {
          ...(normalizedPlan.packageId && { packageId: normalizedPlan.packageId }),
          kind: normalizedPlan.kind,
          periodStart: normalizedPlan.periodStart,
          ...(normalizedPlan.durationYears !== undefined
            ? { durationYears: normalizedPlan.durationYears }
            : {}),
          ...(normalizedPlan.escalation ? { escalation: normalizedPlan.escalation } : {}),
          lines: normalizedPlan.lines.map(({ programId, percent }) => ({
            programId,
            percent,
            title: titles.get(programId),
          })),
          ...(normalizedPlan.taxChanges?.length ? { taxChanges: normalizedPlan.taxChanges } : {}),
          ...(normalizedPlan.cancelledPrograms?.length
            ? { cancelledPrograms: normalizedPlan.cancelledPrograms }
            : {}),
          ...(enrichedStarts?.length ? { startedPrograms: enrichedStarts } : {}),
          ...(normalizedPlan.subsidyChanges?.length
            ? { subsidyChanges: normalizedPlan.subsidyChanges }
            : {}),
        },
      },
    };
  } catch (error) {
    if (error instanceof SupplyDocketUnavailable) return reject(409, error.message);
    throw error;
  }
}
