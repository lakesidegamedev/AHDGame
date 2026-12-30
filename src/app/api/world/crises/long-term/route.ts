import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { loadLongTermCrisesOverview } from "@/lib/crises/queries/loadLongTermCrises";

export const dynamic = "force-dynamic";

export async function GET() {
  const db = await getDb();
  return NextResponse.json(await loadLongTermCrisesOverview(db));
}
