import { loadCorporationDetailPayload } from "@/lib/api/commands/corporations/[id]/handlers";
import CorporationDetailClient, { type InitialCorporationPayload } from "./CorporationDetailClient";

// Per-viewer auth, redaction, and fog-of-war: never cache across users.
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ modView?: string }>;
}

/**
 * Server shell that seeds the corporation detail payload so first paint
 * renders real content instead of a loading skeleton. Failures fall back to
 * null so the client runs its existing fetch and error UI.
 */
export default async function CorporationDetailPage({ params, searchParams }: PageProps) {
  const { id } = await params;
  const resolvedSearchParams = await searchParams;
  const modView = resolvedSearchParams.modView === "1";

  let initialCorpData: InitialCorporationPayload | null = null;
  let initialModView = false;

  try {
    const result = await loadCorporationDetailPayload(id, { modView });
    if (result.ok) {
      // JSON round-trip guarantees plain RSC-serializable values (Dates and
      // ObjectIds become strings) matching GET /api/corporations/[id].
      initialCorpData = JSON.parse(JSON.stringify(result.payload)) as InitialCorporationPayload;
      initialModView = result.modViewEnabled;
    }
  } catch {
    initialCorpData = null;
    initialModView = false;
  }

  return (
    <CorporationDetailClient initialCorpData={initialCorpData} initialModView={initialModView} />
  );
}
