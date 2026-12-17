import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { updateProtectedOperatingFunds } from "@/lib/corporations/commands/capitalOperations/protectedOperatingFunds";
import { updateCorporationSettings } from "@/lib/corporations/commands/capitalOperations/updateCorporationSettings";
import { getDb } from "@/lib/mongodb";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const reserveSchema = z.object({
  kind: z.enum(["fund", "release", "recurring"]),
  amount: z.number().finite().nonnegative(),
});

export async function POST(request: Request, { params }: RouteParams) {
  if (new URL(request.url).searchParams.get("view") !== "operating-reserve") {
    return updateCorporationSettings(request, { params });
  }
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const limit = checkRateLimit(`corporation-operating-reserve:${auth.user.userId}`, 20, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, reserveSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    return await updateProtectedOperatingFunds(
      await getDb(),
      (await params).id,
      auth.user,
      parsed.data
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
