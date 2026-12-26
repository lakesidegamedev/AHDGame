import { NextResponse } from "next/server";
import { handleRouteError } from "@/lib/api/errors";
import { getCachedMaintenanceStatus } from "@/lib/maintenanceStatus";

// GET /api/maintenance - Returns the current maintenance mode status, reason, and expected end time.
// Auth: public
/** GET - public maintenance status (used by the maintenance page) */
export async function GET() {
  try {
    const status = await getCachedMaintenanceStatus();
    return NextResponse.json(status, {
      headers: {
        "Cache-Control": "public, max-age=10, s-maxage=10, stale-while-revalidate=10",
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
