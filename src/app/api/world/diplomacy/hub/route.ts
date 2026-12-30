import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { loadDiplomacyHub } from "@/lib/diplomacy/queries/loadDiplomacyHub";

export const dynamic = "force-dynamic";

export async function GET() {
  const db = await getDb();
  const snapshot = await loadDiplomacyHub(db);
  return NextResponse.json(snapshot);
}
