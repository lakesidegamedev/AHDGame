import { loadCorporationSectorDetailPayload } from "@/lib/corporations/queries/sectorDetail";
import SectorDetailClient from "./SectorDetailClient";
import type { SectorDetailPayload } from "./useSectorPageState";

// Per-viewer auth, redaction, and fog-of-war: never cache across users.
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string; sectorId: string }>;
  searchParams: Promise<{ modView?: string }>;
}

/**
 * Server shell that seeds the sector detail payload so first paint renders
 * real content instead of a loading skeleton. Failures fall back to null so
 * the client runs its existing fetch and error UI.
 */
export default async function SectorDetailPage({ params, searchParams }: PageProps) {
  const { id, sectorId } = await params;
  const resolvedSearchParams = await searchParams;
  const modView = resolvedSearchParams.modView === "1";

  let initialSectorData: SectorDetailPayload | null = null;
  try {
    const result = await loadCorporationSectorDetailPayload(id, sectorId, { modView });
    if (result.ok) {
      // JSON round-trip guarantees plain RSC-serializable values (Dates and
      // ObjectIds become strings) matching GET /api/corporations/[id]/sectors/[sectorId].
      initialSectorData = JSON.parse(JSON.stringify(result.payload)) as SectorDetailPayload;
    }
  } catch {
    initialSectorData = null;
  }

  return <SectorDetailClient initialSectorData={initialSectorData} />;
}
