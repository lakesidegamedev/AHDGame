import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { randomBrandColor } from "@/lib/corporations/brandColor";
import { boardSeatCount, initialBoardSeats } from "@/lib/corporations/board/rules";
import {
  getImperialConfig,
  getImperialEligibleCountries,
  getImperialPossessive,
  getImperialTitle,
} from "@/lib/imperial";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";
import type { Corporation } from "@/lib/db/types/corporation";

import type { CountryId } from "@/lib/constants/countries";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { Document } from "mongodb";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { usersCollection } from "@/lib/db/repositories/users";

const IMPERIAL_STARTING_CAPITAL = 50_000_000;
const IMPERIAL_INITIAL_SHARES = 10_000_000;
const IMPERIAL_SHARE_PRICE = 0.1;

const createSchema = z.object({
  // countryId is runtime-validated below against getImperialEligibleCountries()
  // — the prior compile-time enum stayed in lockstep with the imperial-eligible
  // config list manually; switching to z.string() lets that helper be the
  // single source of truth without a code redeploy when a new imperial country
  // ships.
  countryId: z.string(),
  incomeTier: z.enum(["low", "middle", "high"]).default("high"),
  name: z.string().min(2).max(50),
  gender: z.enum(["male", "female", "nonbinary"]),
  royalHouse: z.string().min(2).max(80),
  homeState: z.string().min(1),
  bio: z.string().max(500).optional(),
});

/**
 * POST /api/imperial-characters — Create a new imperial character.
 * Auth: requireAdmin() — admin only.
 * Errors: 400 (validation, ineligible country, already exists), 403 (not admin).
 */
export async function POST(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, createSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { countryId, name, gender, royalHouse, homeState, bio } = parsed.data;
    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (db) => {
      // Validate country is eligible for imperial characters
      const eligibleCountries = getImperialEligibleCountries();
      if (!eligibleCountries.includes(countryId as CountryId)) {
        return errorResponse(400, `${countryId} is not eligible for imperial characters`);
      }

      // Check no imperial character already exists for this country
      const existing = await imperialCharactersCollection(db).findOne({
        countryId: countryId as CountryId,
      });
      if (existing) {
        return errorResponse(400, `An imperial character already exists for ${countryId}`);
      }

      const imperialConfig = getImperialConfig(countryId as CountryId);
      if (!imperialConfig) {
        return errorResponse(400, "Imperial configuration not found for this country");
      }

      const world = await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
        { _id: "current" },
        { projection: { currentTurn: 1 } }
      );
      const now = new Date();
      const adminUserId = new ObjectId(auth.admin.userId);
      const imperialId = new ObjectId();
      const sequentialId = await getNextSequentialId(db, "imperial");

      // Create imperial character document
      const imperialCharacter: ImperialCharacter = {
        initialIncomeTier: parsed.data.incomeTier,
        incomeTier: parsed.data.incomeTier,
        incomeTaxStartTurn: (world?.currentTurn ?? 0) + 1,
        _id: imperialId,
        userId: adminUserId,
        countryId: countryId as CountryId,
        name,
        gender,
        homeState,
        sequentialId,
        royalHouse,
        bio: bio ?? undefined,
        createdAt: now,
        updatedAt: now,
      };

      await imperialCharactersCollection(db).insertOne(imperialCharacter);

      // Create starter corporation
      const corpSequentialId = await getNextSequentialId(db, "corporation");
      const corporation: Omit<Corporation, "_id"> = {
        name: imperialConfig.corporation.name,
        type: imperialConfig.corporation.sector as Corporation["type"],
        countryId: countryId as CountryId,
        ceoId: imperialId,
        ceoType: "imperial",
        userId: adminUserId,
        headquartersState: homeState,
        liquidCapital: IMPERIAL_STARTING_CAPITAL,
        marketingBudget: 0,
        marketingStrength: 10,
        logisticsBudget: 0,
        logisticsStrength: 0,
        ceoSalary: 0,
        totalShares: IMPERIAL_INITIAL_SHARES,
        boardSeatCount: boardSeatCount(IMPERIAL_INITIAL_SHARES),
        boardOfDirectors: initialBoardSeats(boardSeatCount(IMPERIAL_INITIAL_SHARES), 0),
        sharePrice: IMPERIAL_SHARE_PRICE,
        shareholders: [{ imperialCharacterId: imperialId, shares: IMPERIAL_INITIAL_SHARES }],
        publicFloat: 0,
        brandColor: randomBrandColor(),
        sequentialId: corpSequentialId,
        createdAt: now,
        updatedAt: now,
      };

      await corporationsCollection(db).insertOne(corporation as Corporation);

      // Update user document: set active imperial character
      await usersCollection(db).updateOne(
        { _id: adminUserId },
        {
          $set: {
            activeImperialCharacterId: imperialId,
            activeCharacterType: "imperial" as const,
            updatedAt: now,
          },
        }
      );

      // Soft-delete existing ceremonial NPP for this country
      await nppsCollection<Document>(db).updateMany(
        {
          countryId: countryId as CountryId,
          retiredAt: { $ne: null },
          currentOffice: null,
          party: "independent",
          "personality.ambition": 0,
        },
        { $set: { supersededByImperial: true, updatedAt: now } }
      );

      return NextResponse.json(
        {
          success: true,
          imperialCharacterId: imperialId.toString(),
          sequentialId,
        },
        { status: 201 }
      );
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

/**
 * GET /api/imperial-characters?countryId=UK — Fetch imperial character for a country.
 * Auth: none (public data for country page display).
 * Errors: 400 (missing countryId).
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const countryId = searchParams.get("countryId");
    if (!countryId) {
      return errorResponse(400, "countryId required");
    }

    const db = await getDb();

    // Check if this country shares another's imperial character
    const config = COUNTRY_CONFIGS[countryId as CountryId];
    const resolvedCountryId = config?.imperialSharedWith ?? countryId;

    const imperial = await imperialCharactersCollection(db).findOne({
      countryId: resolvedCountryId as CountryId,
    });

    if (!imperial) {
      return NextResponse.json({ imperial: null });
    }

    const title = getImperialTitle(imperial.countryId, imperial.gender);
    const possessive = getImperialPossessive(imperial.countryId, imperial.gender);
    const borderMap = await fetchBordersByUserIds(db, [imperial.userId]);
    const userBorder = borderMap.get(imperial.userId.toString());

    return NextResponse.json({
      imperial: {
        name: imperial.name,
        title,
        fullName: `${title} ${imperial.name}`,
        possessive,
        royalHouse: imperial.royalHouse,
        avatarUrl: imperial.avatarUrl,
        coatOfArmsUrl: imperial.coatOfArmsUrl,
        borderKey: imperial.borderKey ?? userBorder?.borderKey ?? null,
        tintColor: imperial.tintColor ?? userBorder?.tintColor ?? null,
        sequentialId: imperial.sequentialId,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
