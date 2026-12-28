import { logger } from "@/lib/observability/logger";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { afterCommit } from "@/lib/db/sessionDb";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import {
  handleRouteError,
  errorResponse,
  unauthorized,
  notFound,
  badRequest,
} from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { ObjectId } from "mongodb";
import { createNotification } from "@/lib/notifications";
import { notifyGovernorOfSenateVacancy } from "@/lib/governors/senateVacancy";
import { resignExecutiveOffice } from "@/lib/elections/resignExecutiveOffice";

import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";
import type { Document } from "mongodb";

// POST /api/officials/[id]/resign — Resigns the authenticated character (or any official for admins) from their elected office.
// Auth: requireBasicAuth
// Errors: 400, 401, 404, 429
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const user = auth.user;

    const rateLimit = checkRateLimit(`api/officials/[id]/resign:${user.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json(badRequest("Invalid official ID").toJson(), { status: 400 });
    }
    const officialId = new ObjectId(id);

    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (db) => {
      const officialsCollection = electedOfficialsCollection(db);
      const charactersHandle = charactersCollection(db);

      // Find the official
      const official = await officialsCollection.findOne({ _id: officialId });
      if (!official) {
        return NextResponse.json(notFound("Official not found").toJson(), { status: 404 });
      }

      if (!official.characterId) {
        return NextResponse.json(badRequest("Cannot resign from vacant office").toJson(), {
          status: 400,
        });
      }

      // Check auth: must be the character holding the office OR admin
      const character = await charactersHandle.findOne(
        { _id: official.characterId },
        { projection: { _id: 1, userId: 1, party: 1, currentOffice: 1, careerHistory: 1 } }
      );
      if (!character) {
        return NextResponse.json(notFound("Character not found").toJson(), { status: 404 });
      }

      const isOwner = user.userId === character.userId?.toString();
      if (!isOwner && !user.isAdmin) {
        return NextResponse.json(
          unauthorized("You can only resign from your own offices").toJson(),
          {
            status: 401,
          }
        );
      }

      const isExecutiveOffice =
        official.officeType === "president" || official.officeType === "vicePresident";

      // Legislative resignations are blocked during active candidacies; executive
      // resignations are allowed so a VP can step down before a contingent ballot.
      if (!isExecutiveOffice) {
        const activeElection = await electionCandidatesCollection<Document>(db).findOne({
          characterId: official.characterId,
          electionId: { $exists: true },
          status: "active",
        });

        if (activeElection) {
          return NextResponse.json(
            badRequest("Cannot resign while actively running in an election").toJson(),
            { status: 400 }
          );
        }
      }

      const now = new Date();

      if (isExecutiveOffice) {
        await resignExecutiveOffice(db, official, character, now);
      } else {
        const removed = await officialsCollection.deleteOne({
          _id: officialId,
          characterId: character._id,
        });
        if (removed.deletedCount !== 1)
          return errorResponse(409, "Office holder changed. Refresh and try again.");
      }

      // If Senate, notify governor
      if (official.officeType === "senate" && official.state) {
        await notifyGovernorOfSenateVacancy(db, official.state, official.senateClass);
      }

      const officialCountry = (official.countryId ?? "US") as CountryId;
      const stateLabel = official.state ? formatRaceRegion(official.state, officialCountry) : "";
      const officeDisplay =
        official.officeType === "senate"
          ? `US Senator for ${stateLabel}`
          : official.officeType === "house"
            ? `US Representative for ${stateLabel}-${official.district}`
            : official.officeType === "governor"
              ? `Governor of ${stateLabel}`
              : official.officeType === "vicePresident"
                ? "Vice President of the United States"
                : official.officeType === "president"
                  ? "President of the United States"
                  : official.officeType === "stateSenate"
                    ? `State Senator for ${stateLabel}`
                    : official.officeType === "commons"
                      ? `MP for ${stateLabel}`
                      : official.officeType === "landtag"
                        ? `Member of Landtag for ${stateLabel}`
                        : official.officeType === "regionalCouncil"
                          ? `Regional Councillor for ${stateLabel}`
                          : official.officeType === "npcDelegate"
                            ? `NPC Delegate for ${stateLabel}`
                            : official.officeType === "peoplesCongress"
                              ? `People's Congress Delegate for ${stateLabel}`
                              : formatElectionTypeLabel(official.officeType, officialCountry);

      // Send resignation notification to character
      if (character.userId) {
        await afterCommit(db, () =>
          createNotification({
            userId: character.userId,
            title: "Resigned from Office",
            message: `You have resigned from ${officeDisplay}.`,
            type: "system",
          }).catch((error) => {
            logger.error("value-safety", "Resignation notification failed", error);
          })
        );
      }

      return NextResponse.json({
        success: true,
        message: `You have resigned from ${officeDisplay}`,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
