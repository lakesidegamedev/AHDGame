import { NextResponse } from "next/server";
import { handleRouteError } from "@/lib/api/errors";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { billsCollection } from "@/lib/db/repositories/bills";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { assessPresidentialRatification } from "@/lib/elections/rules/usPresidentialAmendment";
import { getDb } from "@/lib/mongodb";

export async function GET() {
  try {
    const db = await getDb();
    const [game, proposals] = await Promise.all([
      gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { usPresidentialAmendment: 1 } }
      ),
      billsCollection(db)
        .find({
          countryId: COUNTRY_CONFIGS.US.id,
          usPresidentialAmendment: { $exists: true },
        })
        .project({ title: 1, status: 1, usPresidentialAmendment: 1 })
        .sort({ proposedAt: -1 })
        .limit(20)
        .toArray(),
    ]);

    return NextResponse.json({
      method: game?.usPresidentialAmendment?.method ?? "electoral_college",
      proposals: proposals.map((bill) => {
        const ratification = bill.usPresidentialAmendment?.ratification;
        const progress = ratification
          ? {
              ...assessPresidentialRatification(new Set(ratification.stateIds), ratification.votes),
              votingEndsOnTurn: ratification.votingEndsOnTurn,
              stateVotes: ratification.stateIds.map((id: string) => ({
                id,
                vote: ratification.votes[id] ?? "pending",
              })),
            }
          : null;
        return { id: bill._id.toString(), title: bill.title, status: bill.status, progress };
      }),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
