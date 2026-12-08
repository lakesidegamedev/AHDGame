import type { Db } from "mongodb";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { validateDocketPlan, type SupplyPlan } from "@/lib/appropriations/rules";
import type { CountryId } from "@/lib/constants/countries";
import { usesUSAppropriations } from "@/lib/appropriations/rules/usAppropriations";
import { projectSupplyStatement, type SupplyStatement } from "@/lib/appropriations/rules/statement";
import type { FiledSupplyPlan } from "@/lib/db/types/legislation";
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
  const startTurn = appropriationsStartTurn();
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
      "An appropriations bill must contain one funding plan and no other provisions."
    );
  }

  if (usesUSAppropriations(scope)) {
    if (!input.supplyPlan.packageId)
      return reject(400, "Choose one of the twelve federal appropriations bills.");
  } else if (input.supplyPlan.packageId !== undefined) {
    return reject(400, "Only the U.S. federal legislature uses the twelve appropriations bills.");
  }
  const { loadSupplyDocket, SupplyDocketUnavailable } =
    await import("@/lib/appropriations/service");
  try {
    const docket = await loadSupplyDocket(db, scope, turn);
    const error = validateDocketPlan(input.supplyPlan, docket);
    if (error) return reject(400, error);
    const titles = new Map(docket.programs.map((program) => [program.programId, program.title]));
    return {
      ok: true,
      filing: {
        supplyStatement: projectSupplyStatement(docket.statement, input.supplyPlan),
        supplyPlan: {
          ...(input.supplyPlan.packageId && { packageId: input.supplyPlan.packageId }),
          kind: input.supplyPlan.kind,
          periodStart: input.supplyPlan.periodStart,
          lines: input.supplyPlan.lines.map(({ programId, percent }) => ({
            programId,
            percent,
            title: titles.get(programId),
          })),
        },
      },
    };
  } catch (error) {
    if (error instanceof SupplyDocketUnavailable) return reject(409, error.message);
    throw error;
  }
}
