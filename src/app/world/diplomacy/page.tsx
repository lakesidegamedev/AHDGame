import { getDb } from "@/lib/mongodb";
import { loadDiplomacyHub } from "@/lib/diplomacy/queries/loadDiplomacyHub";
import DiplomacyHubClient from "./DiplomacyHubClient";

export const dynamic = "force-dynamic";

export default async function DiplomacyHubPage() {
  const db = await getDb();
  const initialData = await loadDiplomacyHub(db);
  return <DiplomacyHubClient initialData={initialData} />;
}
