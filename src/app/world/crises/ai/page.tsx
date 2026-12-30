import { getDb } from "@/lib/mongodb";
import { loadLongTermCrisesOverview } from "@/lib/crises/queries/loadLongTermCrises";
import LongTermCrisisDetailView from "../LongTermCrisisDetailView";

export const dynamic = "force-dynamic";

export default async function AiCrisisPage() {
  const db = await getDb();
  const data = await loadLongTermCrisesOverview(db);
  const crisis = data.crises.find((c) => c.slug === "ai")!;
  return (
    <LongTermCrisisDetailView
      crisis={crisis}
      currentTurn={data.currentTurn}
      currentYear={data.currentYear}
    />
  );
}
