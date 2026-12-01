import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError } from "@/lib/api/errors";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { loadPageAlerts } from "@/lib/notifications/loadPageAlerts";

export const GET = withNoStore(async () => {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const alerts = await loadPageAlerts(await getDb(), new ObjectId(auth.user.userId));
    return NextResponse.json({ alerts });
  } catch (error) {
    return handleRouteError(error);
  }
});
