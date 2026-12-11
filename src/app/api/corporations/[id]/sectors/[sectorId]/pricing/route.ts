import { setSectorPricing } from "@/lib/corporations/commands/sectorOperations/setSectorPricing";
import {
  getRetailSiteConfig,
  updateRetailSiteConfig,
} from "@/lib/corporations/commands/sectorOperations/retailSiteConfig";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

// GET /api/corporations/[id]/sectors/[sectorId]/pricing — Read retail site pricing & stock config.
// Auth: requireBasicAuth (CEO)
// Errors: 400, 403, 404
export async function GET(request: Request, { params }: RouteParams) {
  return getRetailSiteConfig(request, { params });
}

// POST /api/corporations/[id]/sectors/[sectorId]/pricing — Set sector pricing posture or retail site config.
// Auth: requireBasicAuth (CEO)
// Errors: 400, 403, 404
export async function POST(request: Request, { params }: RouteParams) {
  if (new URL(request.url).searchParams.get("scope") === "retail-config") {
    return updateRetailSiteConfig(request, { params });
  }
  return setSectorPricing(request, { params });
}
