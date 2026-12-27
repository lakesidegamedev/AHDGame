import { NextResponse } from "next/server";
import type { Document } from "mongodb";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { requireWorldAccessToken } from "@/lib/api/requireWorldAccessToken";
import { authConfig } from "@/lib/config/auth";
import { getDb } from "@/lib/mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { usersCollection } from "@/lib/db/repositories/users";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { countryStateCollection } from "@/lib/db/repositories/countryState";
import { worldAccessCodesCollection } from "@/lib/db/repositories/worldAccessCodes";
import { worldAccessGrantsCollection } from "@/lib/db/repositories/worldAccessGrants";

export async function GET(request: Request) {
  try {
    if (!authConfig.worldAccessGateEnabled()) {
      return errorResponse(404, "Not found");
    }
    const auth = await requireWorldAccessToken(request);
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const now = new Date();

    const [
      gameStateDoc,
      gameConfigDoc,
      usersTotal,
      admittedUsers,
      humanCharsTotal,
      charsByCountryRows,
      activeHumanCandidacies,
      activeElectionDocs,
      officialsTotal,
      officialsByCountryRows,
      countryStateDocs,
      grantsTotal,
      grantsClaimed,
      multiUseCodeDocs,
    ] = await Promise.all([
      gameStateCollection<{ _id: string } & Document>(db).findOne(
        { _id: "current" },
        {
          projection: {
            currentTurn: 1,
            currentYear: 1,
            isActive: 1,
            pausedAt: 1,
            nextScheduledTurn: 1,
            preset: 1,
            regionMode: 1,
            preIteration: 1,
          },
        }
      ),
      gameConfigCollection<{ _id: string } & Document>(db).findOne(
        { _id: "default" },
        {
          projection: {
            secondProfileEnabled: 1,
            discordLinkRequiredForCharacter: 1,
            maintenanceMode: 1,
            registrationEnabled: 1,
            campaignLiveGdpBasisEnabled: 1,
          },
        }
      ),
      usersCollection<Document>(db).countDocuments({}),
      usersCollection<Document>(db).countDocuments({
        $or: [
          { worldAccessGrantedAt: { $exists: true, $ne: null } },
          { isAdmin: true },
          { role: { $in: ["admin", "moderator"] } },
        ],
      }),
      charactersCollection<Document>(db).countDocuments({
        userId: { $exists: true, $ne: null },
      }),
      charactersCollection<Document>(db)
        .aggregate<{ _id: string | null; count: number }>([
          { $match: { userId: { $exists: true, $ne: null } } },
          { $group: { _id: "$countryId", count: { $sum: 1 } } },
          { $sort: { _id: 1 } },
        ])
        .toArray(),
      electionCandidatesCollection<Document>(db).countDocuments({
        status: "active",
        isNPP: { $ne: true },
      }),
      electionsCollection<Document>(db)
        .find(
          { status: "active" },
          {
            projection: {
              countryId: 1,
              electionType: 1,
              type: 1,
              endTurn: 1,
              primaryEndTurn: 1,
              primaryEndTime: 1,
            },
          }
        )
        .toArray(),
      electedOfficialsCollection<Document>(db).countDocuments({}),
      electedOfficialsCollection<Document>(db)
        .aggregate<{ _id: string | null; count: number }>([
          { $group: { _id: "$countryId", count: { $sum: 1 } } },
          { $sort: { _id: 1 } },
        ])
        .toArray(),
      countryStateCollection<Document>(db)
        .find(
          {},
          {
            projection: {
              _id: 1,
              governmentType: 1,
              governmentTypeLabelOverride: 1,
              hasLeaderConfidenceModel: 1,
            },
          }
        )
        .sort({ _id: 1 })
        .toArray(),
      worldAccessGrantsCollection<Document>(db).countDocuments({}),
      worldAccessGrantsCollection<Document>(db).countDocuments({
        claimedAt: { $exists: true, $ne: null },
      }),
      worldAccessCodesCollection<Document>(db)
        .find(
          { maxUses: { $gt: 1 } },
          {
            projection: {
              code: 1,
              usesCount: 1,
              maxUses: 1,
              label: 1,
              note: 1,
            },
          }
        )
        .sort({ createdAt: -1 })
        .toArray(),
    ]);

    const currentTurn =
      typeof gameStateDoc?.currentTurn === "number" ? gameStateDoc.currentTurn : 0;

    const charsByCountry: Record<string, number> = {};
    for (const row of charsByCountryRows) {
      charsByCountry[row._id ?? "UNKNOWN"] = row.count;
    }

    const officialsByCountry: Record<string, number> = {};
    for (const row of officialsByCountryRows) {
      officialsByCountry[row._id ?? "UNKNOWN"] = row.count;
    }

    const electionBuckets = new Map<
      string,
      {
        countryId: string;
        count: number;
        types: Set<string>;
        minEndTurn: number | null;
        maxEndTurn: number | null;
        anyPrimaryOpen: boolean;
      }
    >();

    for (const doc of activeElectionDocs) {
      const countryId =
        typeof doc.countryId === "string" && doc.countryId ? doc.countryId : "UNKNOWN";
      let bucket = electionBuckets.get(countryId);
      if (!bucket) {
        bucket = {
          countryId,
          count: 0,
          types: new Set<string>(),
          minEndTurn: null,
          maxEndTurn: null,
          anyPrimaryOpen: false,
        };
        electionBuckets.set(countryId, bucket);
      }
      bucket.count += 1;
      const electionType =
        typeof doc.electionType === "string"
          ? doc.electionType
          : typeof doc.type === "string"
            ? doc.type
            : "unknown";
      bucket.types.add(electionType);
      if (typeof doc.endTurn === "number" && Number.isFinite(doc.endTurn)) {
        if (bucket.minEndTurn === null || doc.endTurn < bucket.minEndTurn) {
          bucket.minEndTurn = doc.endTurn;
        }
        if (bucket.maxEndTurn === null || doc.endTurn > bucket.maxEndTurn) {
          bucket.maxEndTurn = doc.endTurn;
        }
      }
      const primaryOpenByTurn =
        typeof doc.primaryEndTurn === "number" && doc.primaryEndTurn > currentTurn;
      const primaryOpenByTime =
        typeof doc.primaryEndTurn !== "number" &&
        doc.primaryEndTime != null &&
        new Date(doc.primaryEndTime as string | number | Date) > now;
      if (primaryOpenByTurn || primaryOpenByTime) {
        bucket.anyPrimaryOpen = true;
      }
    }

    const electionsByCountry = Array.from(electionBuckets.values())
      .sort((a, b) => a.countryId.localeCompare(b.countryId))
      .map((bucket) => ({
        countryId: bucket.countryId,
        count: bucket.count,
        types: Array.from(bucket.types).sort(),
        minEndTurn: bucket.minEndTurn,
        maxEndTurn: bucket.maxEndTurn,
        anyPrimaryOpen: bucket.anyPrimaryOpen,
      }));

    const payload = {
      gameState: gameStateDoc
        ? {
            currentTurn: gameStateDoc.currentTurn ?? null,
            currentYear: gameStateDoc.currentYear ?? null,
            isActive: gameStateDoc.isActive ?? null,
            pausedAt: gameStateDoc.pausedAt ?? null,
            nextScheduledTurn: gameStateDoc.nextScheduledTurn ?? null,
            preset: gameStateDoc.preset ?? null,
            regionMode: gameStateDoc.regionMode ?? null,
            preIteration: gameStateDoc.preIteration ?? null,
          }
        : null,
      gameConfig: gameConfigDoc
        ? {
            secondProfileEnabled: gameConfigDoc.secondProfileEnabled ?? null,
            discordLinkRequiredForCharacter: gameConfigDoc.discordLinkRequiredForCharacter ?? null,
            maintenanceMode: gameConfigDoc.maintenanceMode ?? null,
            registrationEnabled: gameConfigDoc.registrationEnabled ?? null,
            campaignLiveGdpBasisEnabled: gameConfigDoc.campaignLiveGdpBasisEnabled ?? null,
          }
        : null,
      adoption: {
        usersTotal,
        admittedUsers,
        humanCharsTotal,
        charsByCountry,
        activeHumanCandidacies,
      },
      elections: {
        activeTotal: activeElectionDocs.length,
        byCountry: electionsByCountry,
      },
      officials: {
        total: officialsTotal,
        byCountry: officialsByCountry,
      },
      countryState: countryStateDocs.map((doc) => ({
        _id: doc._id,
        governmentType: doc.governmentType ?? null,
        governmentTypeLabelOverride: doc.governmentTypeLabelOverride ?? null,
        hasLeaderConfidenceModel: doc.hasLeaderConfidenceModel === true,
      })),
      access: {
        grantsTotal,
        grantsClaimed,
        multiUseCodes: multiUseCodeDocs.map((doc) => ({
          code: doc.code,
          usesCount: doc.usesCount ?? 0,
          maxUses: doc.maxUses ?? 1,
          label:
            typeof doc.label === "string"
              ? doc.label
              : typeof doc.note === "string"
                ? doc.note
                : null,
        })),
      },
    };

    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
