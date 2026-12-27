import CoalitionDetailClient from "./CoalitionDetailClient";
import { loadCoalitionDetailResponse as getCoalitionDetail } from "@/lib/coalitions/loadCoalitionDetail";

export const dynamic = "force-dynamic";

export default async function CoalitionDetailPage({
  params,
}: {
  params: Promise<{ code: string; id: string }>;
}) {
  const { code, id } = await params;
  let initialCoalition = null;
  try {
    const res = await getCoalitionDetail(
      new Request(`http://localhost/api/country/${code}/coalitions/${id}`),
      { params: Promise.resolve({ code, id }) }
    );
    if (res.status === 200) {
      initialCoalition = await res.json();
    }
  } catch {
    initialCoalition = null;
  }
  return <CoalitionDetailClient code={code} id={id} initialCoalition={initialCoalition} />;
}
