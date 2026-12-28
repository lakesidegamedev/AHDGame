import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { loadDiplomacyMapOverlay } from "@/lib/diplomacy/queries/loadMapOverlay";

export const dynamic = "force-dynamic";

export async function GET() {
  const db = await getDb();
  const overlay = await loadDiplomacyMapOverlay(db);
  return NextResponse.json(overlay);
}
