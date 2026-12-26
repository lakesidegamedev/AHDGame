/**
 * POST /api/corporations/[id]/subsidiary/relocate-hq
 * Parent-controlled HQ relocation for a wholly-owned or controlled subsidiary
 * (S#508). Reuses the canonical relocation validation, fees, bond/cash funding,
 * and cross-currency conversion pipeline.
 */
import { runHeadquartersRelocation } from "@/lib/corporations/commands/capitalOperations/relocateHeadquarters";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  return runHeadquartersRelocation(request, { params }, { requireParentControl: true });
}
