import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdminAuth } from "@/lib/api/withAdminAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { parseJsonBody } from "@/lib/api/validate";
import { getGameStateCore } from "@/lib/gameState";
import { issueAdminSovereignBondSeries } from "@/lib/bonds/sovereign";
import { SOVEREIGN_BOND_MATURITY_ADMIN_OPTIONS } from "@/lib/db/types/bond";
import { countryIdSchema } from "@/lib/api/schemas/country";

const schema = z.object({
  countryId: countryIdSchema,
  faceValue: z.number().min(100_000).optional(),
  useQuarterDeficit: z.boolean().optional(),
  maturityTurns: z
    .number()
    .int()
    .refine((value) => SOVEREIGN_BOND_MATURITY_ADMIN_OPTIONS.includes(value as 48 | 96 | 240), {
      message: "Maturity must be 48, 96, or 240 turns.",
    })
    .optional(),
});

export const POST = withAdminAuth(async (_auth, request: Request) => {
  try {
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { countryId, faceValue, maturityTurns, useQuarterDeficit } = parsed.data;
    const db = await getDb();
    const gameState = await getGameStateCore();
    const currentTurn = gameState?.currentTurn ?? 1;

    const result = await issueAdminSovereignBondSeries(db, {
      countryId,
      turn: currentTurn,
      now: new Date(),
      faceValue,
      maturityTurns: maturityTurns as 48 | 96 | 240 | undefined,
      useQuarterDeficit,
    });

    if (!result) {
      return errorResponse(400, "No sovereign issuance was created for the selected country.");
    }

    return NextResponse.json({
      success: true,
      message: `Created ${countryId} sovereign bond offer: ${result.issueAmount.toLocaleString()} funded and ${result.unsoldAmount.toLocaleString()} awaiting buyers, at ${result.couponRate.toFixed(2)}%.`,
      result: {
        bondId: result.bondId.toString(),
        countryId: result.countryId,
        issueAmount: result.issueAmount,
        requestedAmount: result.requestedAmount,
        unsoldAmount: result.unsoldAmount,
        couponRate: result.couponRate,
        newPrincipal: result.newPrincipal,
        newDebtInterest: result.newDebtInterest,
        newSurplus: result.newSurplus,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
});
