import { requireAdmin } from "@/lib/api/requireAdmin";
import { withAdminRoute } from "@/lib/api/withAdminAuth";
/**
 * GET  /api/admin/country/[code]/cabinet-nominations — list all cabinet nominations
 * POST /api/admin/country/[code]/cabinet-nominations — force actions on nominations
 */
import { NextResponse } from "next/server";
import { initialMinisterialActionFields } from "@/lib/cabinet/ministerialActionPool";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { parseBoundedIntParam, parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { CabinetNomination, CabinetMember } from "@/lib/db/types/cabinet";
import type { Character, CareerEvent } from "@/lib/db/types/character";
import type { OfficeType } from "@/lib/db/types/character";
import { CABINET_POSITIONS, getCabinetPositionById } from "@/lib/constants";
import { UK_CABINET_POSITIONS } from "@/lib/countries/uk/cabinet/positions";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { resetCabinetSettingCooldowns } from "@/lib/db/collections/cabinetSettings";
import { getGameTime } from "@/lib/time/gameTime";
import { z } from "zod";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";

const actionSchema = z.object({
  nominationId: z.string().length(24),
  action: z.enum(["force_confirm", "force_reject", "withdraw", "reset"]),
});

const US_POSITION_IDS = CABINET_POSITIONS.map((p) => p.id);
const UK_POSITION_IDS = UK_CABINET_POSITIONS.map((p) => p.id);

function getPositionName(positionId: string): string {
  const us = getCabinetPositionById(positionId);
  if (us) return us.name;
  const uk = UK_CABINET_POSITIONS.find((p) => p.id === positionId);
  if (uk) return uk.name;
  return positionId;
}

export const GET = withAdminRoute(
  async (_auth, request: Request, { params }: { params: Promise<{ code: string }> }) => {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const { searchParams } = new URL(request.url);
    const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1);
    const limit = parseBoundedIntParam(searchParams, "limit", 10, 1, 100);

    const db = await getDb();

    const positionIds = countryId === COUNTRY_CONFIGS.UK.id ? UK_POSITION_IDS : US_POSITION_IDS;
    const query = { positionId: { $in: positionIds } };

    const collection = cabinetNominationsCollection(db);
    const [nominations, total] = await Promise.all([
      collection
        .find(query)
        .sort({ proposedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      collection.countDocuments(query),
    ]);

    return NextResponse.json({
      nominations: nominations.map((n) => ({
        id: n._id.toString(),
        positionId: n.positionId,
        positionName: getPositionName(n.positionId),
        nomineeCharacterId: n.nomineeCharacterId?.toString() ?? null,
        nomineeNppId: n.nomineeNppId?.toString() ?? null,
        nomineeMode: n.nomineeMode ?? "character",
        nomineeCharacterName: n.nomineeCharacterName,
        nomineeParty: n.nomineeParty ?? null,
        proposedByPresidentName: n.proposedByPresidentName ?? "President",
        status: n.status,
        votesFor: n.votesFor ?? 0,
        votesAgainst: n.votesAgainst ?? 0,
        votesAbstain: n.votesAbstain ?? 0,
        votingEndsAt: n.votingEndsAt?.toISOString() ?? null,
        proposedAt: n.proposedAt?.toISOString() ?? new Date().toISOString(),
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  }
);

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const { code } = await params;
  const routeCountryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[routeCountryId]) {
    return errorResponse(400, "Invalid country code");
  }

  try {
    const parsed = await parseJsonBody(request, actionSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { nominationId, action } = parsed.data;

    const db = await getDb();
    const nomination = await cabinetNominationsCollection(db).findOne({
      _id: new ObjectId(nominationId),
      countryId: routeCountryId,
    });

    if (!nomination) {
      return errorResponse(404, "Nomination not found");
    }

    const now = new Date();
    const posName = getCabinetPositionById(nomination.positionId)?.name ?? nomination.positionId;

    if (action === "force_confirm") {
      // Update nomination to confirmed
      await cabinetNominationsCollection(db).updateOne(
        { _id: nomination._id },
        {
          $set: {
            status: "confirmed",
            confirmedAt: now,
            updatedAt: now,
          },
        }
      );

      // Update or create cabinet member record
      await cabinetMembersCollection(db).updateOne(
        { countryId: nomination.countryId, positionId: nomination.positionId },
        {
          $set: {
            characterId: nomination.nomineeCharacterId,
            isNPP: nomination.nomineeMode === "npp",
            nppId: nomination.nomineeNppId ?? undefined,
            characterName: nomination.nomineeCharacterName,
            party: nomination.nomineeParty,
            appointedAt: now,
            confirmedAt: now,
            updatedAt: now,
          },
          $setOnInsert: {
            positionId: nomination.positionId,
            ...initialMinisterialActionFields(now),
            createdAt: now,
          },
        },
        { upsert: true }
      );

      // Clear the predecessor's setting cooldowns so the new holder can change
      // settings immediately (cabinetSettings is keyed by position, not holder).
      await resetCabinetSettingCooldowns(db, nomination.countryId ?? "US", nomination.positionId);

      // Add career history entry for cabinet confirmation (US only - UK uses direct appointment).
      // NPP nominees have no character doc, so skip the push for them.
      if (countryHasFeature("usApi", nomination.countryId) && nomination.nomineeCharacterId) {
        const cabinetOffice: OfficeType = { type: "usCabinet", positionId: nomination.positionId };
        const careerEvent: CareerEvent = {
          type: "appointed",
          office: cabinetOffice,
          officeLabel: getOfficeLabel(cabinetOffice, "US"),
          party: nomination.nomineeParty,
          partyCountryId: "US",
          date: now,
        };
        await charactersCollection(db).updateOne(
          { _id: nomination.nomineeCharacterId },
          { $push: { careerHistory: careerEvent } }
        );
      }

      return NextResponse.json({
        message: `${nomination.nomineeCharacterName} confirmed as ${posName}`,
      });
    }

    if (action === "force_reject") {
      await cabinetNominationsCollection(db).updateOne(
        { _id: nomination._id },
        {
          $set: {
            status: "rejected",
            rejectedAt: now,
            updatedAt: now,
          },
        }
      );

      return NextResponse.json({
        message: `Nomination of ${nomination.nomineeCharacterName} for ${posName} rejected`,
      });
    }

    if (action === "withdraw") {
      await cabinetNominationsCollection(db).updateOne(
        { _id: nomination._id },
        {
          $set: {
            status: "withdrawn",
            updatedAt: now,
          },
        }
      );

      return NextResponse.json({
        message: `Nomination of ${nomination.nomineeCharacterName} for ${posName} withdrawn`,
      });
    }

    if (action === "reset") {
      // Anchor votingEndsAt + votingEndsOnTurn to the game clock so the
      // re-opened window matches what the user-facing POST writes.
      const gameTimeForReset = await getGameTime();
      const VOTING_DURATION_HOURS = 24;
      const votingEndsAt = new Date(
        gameTimeForReset.effectiveNow.getTime() + VOTING_DURATION_HOURS * 60 * 60 * 1000
      );
      const votingEndsOnTurn = gameTimeForReset.currentTurn + VOTING_DURATION_HOURS;
      await cabinetNominationsCollection(db).updateOne(
        { _id: nomination._id },
        {
          $set: {
            status: "active",
            votesFor: 0,
            votesAgainst: 0,
            votesAbstain: 0,
            votes: {},
            votingStartedAt: now,
            votingEndsAt,
            votingEndsOnTurn,
            updatedAt: now,
          },
          $unset: {
            confirmedAt: "",
            rejectedAt: "",
          },
        }
      );

      return NextResponse.json({
        message: `Nomination of ${nomination.nomineeCharacterName} for ${posName} reset to active voting`,
      });
    }

    return errorResponse(400, "Invalid action");
  } catch (error) {
    return handleRouteError(error);
  }
}
