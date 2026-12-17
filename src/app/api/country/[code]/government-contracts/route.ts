import { getAuthUserWithCharacter } from "@/lib/auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse } from "@/lib/api/errors";
import { contractContext, contractRouteError, privateJson } from "@/lib/governmentContracts/api";
import { publishTenderSchema } from "@/lib/governmentContracts/schemas";
import { publishTender } from "@/lib/governmentContracts/commands";
import { normalizePage } from "@/lib/governmentContracts/rules";
import { listGovernmentTenders } from "@/lib/governmentContracts/queries";
import { loadCountryRequirements } from "@/lib/governmentContracts/requirements";
import type { TenderTab, ContractType } from "@/lib/governmentContracts/types";
type Context = { params: Promise<{ code: string }> };
export async function GET(request: Request, { params }: Context) {
  try {
    const { code } = await params;
    const { db, countryId, turn } = await contractContext(code);
    const q = new URL(request.url).searchParams;
    const tab = q.get("tab") ?? "active",
      type = q.get("type") ?? "all";
    const supplier = q.get("supplier") ?? "all";
    if (supplier !== "all" && supplier !== "mine" && !/^[a-f0-9]{24}$/.test(supplier))
      return errorResponse(400, "Invalid corporation filter.");
    const viewer = supplier !== "all" ? await getAuthUserWithCharacter() : null;
    if (supplier !== "all" && !viewer)
      return errorResponse(401, "Sign in to filter contracts for your corporations.");
    if (
      !["active", "closed", "awarded", "contractors", "canceled"].includes(tab) ||
      !["all", "defence", "extraction"].includes(type)
    )
      return errorResponse(400, "Invalid contract tab or type.");
    const listing = await listGovernmentTenders(
      db,
      countryId,
      tab as TenderTab,
      type === "all" ? undefined : (type as ContractType),
      normalizePage(q.get("page")),
      turn,
      viewer
        ? { userId: viewer.userId, ...(supplier !== "mine" ? { corporationId: supplier } : {}) }
        : undefined
    );
    // The same postings the minister's panel shows, so a supplier browsing the country board
    // sees what the ministry is short of without having to find the right corporation page.
    // Extraction tenders carry no requirement, so the read is skipped for that filter.
    const requirements =
      type === "extraction" ? undefined : await loadCountryRequirements(db, countryId, turn);
    return privateJson({ ...listing, ...(requirements ? { requirements } : {}) });
  } catch (e) {
    return contractRouteError(e, request);
  }
}
export async function POST(request: Request, { params }: Context) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const rate = checkRateLimit("government-contracts:" + auth.user.userId, 20, 60000);
    if (!rate.ok) return rateLimitResponse(rate.retryAfter);
    const parsed = await parseJsonBody(request, publishTenderSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { code } = await params;
    const { db, countryId, turn } = await contractContext(code);
    const id = await publishTender(db, countryId, parsed.data, auth.user, turn, new Date());
    return privateJson({ tenderId: id });
  } catch (e) {
    return contractRouteError(e, request);
  }
}
