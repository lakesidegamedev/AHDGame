import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { getCachedWorldFlags } from "@/lib/world/loadWorldFlags";

export async function GET() {
  const db = await getDb();
  const flags = await getCachedWorldFlags(db);
  return NextResponse.json(flags, { headers: { "Cache-Control": "no-store" } });
}
