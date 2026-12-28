import { loadCoalitionDetailResponse } from "@/lib/coalitions/loadCoalitionDetail";

// GET /api/coalitions/[id]?country=us — Returns full coalition details
export async function GET(
  request: Request,
  context: { params: Promise<{ code: string; id: string }> }
) {
  return loadCoalitionDetailResponse(request, context);
}
