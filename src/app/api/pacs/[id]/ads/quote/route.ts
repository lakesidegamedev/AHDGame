import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { quotePacAds } from "@/lib/pacs/commands/ads";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const query = new URL(request.url).searchParams;
    const candidateId = query.get("candidateId");
    const stateId = query.get("stateId");
    if (!candidateId || !stateId) return errorResponse(400, "candidateId and stateId are required");
    const rawCount = Number(query.get("count") ?? "1");
    const count = Number.isInteger(rawCount) && rawCount > 0 ? Math.min(50, rawCount) : 1;
    const rawDirection = query.get("direction");
    const direction = rawDirection === "oppose" ? "oppose" : "support";
    const db = await getDb();
    const quote = await quotePacAds(db, new ObjectId(id), {
      candidateId,
      stateId,
      count,
      direction,
    });
    return NextResponse.json({
      enabled: quote.quote.enabled,
      currentTurn: quote.quote.currentTurn,
      count: quote.quote.count,
      maxCount: quote.quote.maxCount,
      actionCost: quote.quote.actionCost,
      targets: quote.quote.targets.map((target) => ({
        dimension: target.dimension,
        bucket: target.bucket,
        label: target.label,
        dimLabel: target.dimLabel,
        audienceShare: target.audienceShare,
        eligibleAudience: target.eligibleAudience,
        cohesion: target.cohesion,
        cost: target.cost,
        currentBonus: target.currentBonus,
        afterBonus: target.afterBonus,
        maxCount: target.maxCount,
        available: target.available,
      })),
      candidate: {
        candidateId: quote.candidate._id.toString(),
        electionId: quote.election._id.toString(),
        electionName: `${formatRaceRegion(quote.election.state, (quote.election.countryId ?? "US") as CountryId)} ${formatElectionTypeLabel(quote.election.electionType, quote.election.countryId)}`,
        stateId,
      },
      raceSpend: quote.raceSpend,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
