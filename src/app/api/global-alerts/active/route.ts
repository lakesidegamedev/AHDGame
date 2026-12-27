// GET /api/global-alerts/active - Active (non-expired, non-dismissed) global alerts for the current user.
// Auth: requireAuth.

import { conditionalJson } from "@/lib/api/conditionalJson";
import { requireAuth } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import {
  filterGlobalAlertsForUser,
  getCachedActiveGlobalAlertsRaw,
} from "@/lib/globalAlerts/loadActiveGlobalAlerts";

export async function GET(request: Request) {
  const auth = await requireAuth();
  if (!auth.ok) return auth.response;

  const db = await getDb();
  const rawAlerts = await getCachedActiveGlobalAlertsRaw(db);
  const alerts = filterGlobalAlertsForUser(rawAlerts, auth.user.userId);

  // Per-user (filters out this user's dismissed alerts) - private ETag/304 only.
  return conditionalJson(request, { alerts });
}
