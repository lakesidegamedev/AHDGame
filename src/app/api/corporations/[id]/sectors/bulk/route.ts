import { bulkSetSectorOperations } from "@/lib/corporations/commands/sectorOperations/bulkSetSectorOperations";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/corporations/[id]/sectors/bulk: change many sites at once. Takes the
// control panel's settings, an action on chosen sites, or one setting for every
// holding of a sector type (or all types) in one country.
// Auth: requireBasicAuth (CEO only). Errors: 400, 403, 404, 429.
export async function POST(request: Request, { params }: RouteParams) {
  return bulkSetSectorOperations(request, { params });
}
