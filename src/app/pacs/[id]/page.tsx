import PacDetailClient from "./PacDetailClient";
import { GET as getPacDetail } from "@/app/api/pacs/[id]/route";

export const dynamic = "force-dynamic";

export default async function PacDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let initialDetail = null;
  try {
    const res = await getPacDetail(new Request(`http://localhost/api/pacs/${id}`), {
      params: Promise.resolve({ id }),
    });
    if (res.status === 200) {
      initialDetail = await res.json();
    }
  } catch {
    initialDetail = null;
  }
  return <PacDetailClient id={id} initialDetail={initialDetail} />;
}
