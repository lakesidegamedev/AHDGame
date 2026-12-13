import { setSectorPolicy } from "@/lib/corporations/commands/sectorOperations/setSectorPolicy";
import { setRetailWholesalePool } from "@/lib/corporations/commands/sectorOperations/setRetailWholesalePool";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

// POST /api/corporations/[id]/sectors/[sectorId]/policy — Update production policy or retail wholesale pool opt-in.
// Auth: requireBasicAuth
// Errors: 400, 403, 404
export async function POST(request: Request, { params }: RouteParams) {
  if (new URL(request.url).searchParams.get("scope") === "retail-pool") {
    return setRetailWholesalePool(request, { params });
  }
  return setSectorPolicy(request, { params });
}
