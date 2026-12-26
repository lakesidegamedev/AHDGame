import UnionDashboardClient from "./UnionDashboardClient";
import type { InitialUnionPayload } from "./initialUnionPayload";
import { GET as getUnionDetail } from "@/lib/api/commands/unions/[id]/handlers";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function UnionDashboardPage({ params }: PageProps) {
  const { id } = await params;
  let initialUnionData: InitialUnionPayload | null = null;
  let initialNotFound = false;
  try {
    const res = await getUnionDetail(new Request(`http://localhost/api/unions/${id}`), {
      params: Promise.resolve({ id }),
    });
    if (res.status === 200) {
      initialUnionData = (await res.json()) as InitialUnionPayload;
    } else if (res.status === 404) {
      initialNotFound = true;
    }
  } catch {
    initialUnionData = null;
  }
  return (
    <UnionDashboardClient
      id={id}
      initialUnionData={initialUnionData}
      initialNotFound={initialNotFound}
    />
  );
}
