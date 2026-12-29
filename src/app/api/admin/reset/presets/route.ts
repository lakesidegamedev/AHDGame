import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError } from "@/lib/api/errors";
import { RESET_PRESETS } from "@/lib/constants/historicalSeatsTables";
import { openableCountries } from "@/lib/world/openCountries";
import { eraReadiness } from "@/lib/world/eraReadiness";

export async function GET() {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    return NextResponse.json({
      presets: RESET_PRESETS.map((preset) => ({
        ...preset,
        unfinishedReason: eraReadiness(preset.id).reason,
        openable: openableCountries(preset.id),
        ...(preset.id === "2027-default" ? { openableRp: openableCountries(preset.id, "rp") } : {}),
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
