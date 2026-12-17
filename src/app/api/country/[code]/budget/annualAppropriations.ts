import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, statusResponse } from "@/lib/api/errors";
import { requireAuth, requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import {
  readNationalAnnualBudget,
  tableNationalAnnualBudget,
} from "@/lib/budget/nationalAnnualBudget";
import type { AnnualAppropriationCountry } from "@/lib/budget/rules/annualAppropriations";

const bodySchema = z
  .object({
    fiscalYear: z.number().int().positive(),
    limits: z
      .array(
        z.object({
          departmentId: z.string().min(1).max(120),
          discretionaryLimit: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        })
      )
      .min(1)
      .max(100),
  })
  .strict();

export async function readAnnualAppropriations(country: AnnualAppropriationCountry) {
  const auth = await requireAuth();
  if (!auth.ok) return auth.response;
  const budget = await readNationalAnnualBudget(await getDb(), country, auth.user.character?._id);
  return budget
    ? NextResponse.json(budget)
    : errorResponse(404, "Annual appropriations are unavailable.");
}

export async function tableAnnualAppropriations(
  request: Request,
  country: AnnualAppropriationCountry
) {
  const auth = await requireHumanSessionWithCharacter(request);
  if (!auth.ok) return auth.response;
  const rateLimit = checkRateLimit(
    `annual-appropriations:${auth.user.userId}:${country}`,
    10,
    60_000
  );
  if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
  const parsed = await parseJsonBody(request, bodySchema);
  if (!parsed.success) return errorResponse(parsed.status, parsed.error);
  const result = await tableNationalAnnualBudget(
    await getDb(),
    country,
    auth.user.character,
    parsed.data.fiscalYear,
    parsed.data.limits
  );
  return statusResponse(result.status, result.body);
}
