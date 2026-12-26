import { ObjectId } from "mongodb";
import PacDetailClient from "./PacDetailClient";
import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { getPoliticalGroupDetail } from "@/lib/pacs/queries";

export const dynamic = "force-dynamic";

export default async function PacDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let initialDetail = null;
  if (ObjectId.isValid(id)) {
    try {
      const viewer = await getAuthUserWithCharacter().catch(() => null);
      const db = await getDb();
      const raw = await getPoliticalGroupDetail(
        db,
        new ObjectId(id),
        viewer?.character?._id ?? null
      );
      initialDetail = JSON.parse(JSON.stringify(raw));
    } catch {
      initialDetail = null;
    }
  }
  return <PacDetailClient id={id} initialDetail={initialDetail} />;
}
