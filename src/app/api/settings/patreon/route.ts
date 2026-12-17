import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import {
  PATREON_BORDER_OPTIONS,
  canUseProfileBorder,
  getBorderRequiredTier,
  isBorderSeasonallyActive,
  isPatreonActive,
  type ProfileBorderKey,
} from "@/lib/db/types/patreon";
import type { User } from "@/lib/db/types/user";
import { usersCollection } from "@/lib/db/repositories/users";

const borderKeys = PATREON_BORDER_OPTIONS.map((option) => option.key) as [
  ProfileBorderKey,
  ...ProfileBorderKey[],
];
const adPreferenceKeys = ["ad-free", "player-only", "all-ads"] as const;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

function getPatreonAdPreference(user: User): "ad-free" | "player-only" | "all-ads" {
  if (user.patreonAdPreference) return user.patreonAdPreference;
  return user.adsDisabled ? "ad-free" : "all-ads";
}

const patchSchema = z.object({
  adsDisabled: z.boolean().optional(),
  patreonAdPreference: z.enum(adPreferenceKeys).optional(),
  patreonHighlightColor: z
    .string()
    .regex(HEX_COLOR_REGEX, "Highlight color must be a 6-digit hex color")
    .nullable()
    .optional(),
  patreonProfileBorder: z.enum(borderKeys).nullable().optional(),
});

export async function PATCH(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, patchSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);
    const user = await usersCollection(db).findOne({ _id: userId });
    if (!user) {
      return errorResponse(404, "User not found");
    }

    // Admins bypass supporter requirements for full cosmetic access.
    const isAdmin = Boolean(user.role === "admin" || user.isAdmin);
    const patronActive = isPatreonActive(user.patreonTier ?? null, user.patreonExpiresAt ?? null);
    const touchesSupporterOnlyFields =
      parsed.data.adsDisabled !== undefined ||
      parsed.data.patreonAdPreference !== undefined ||
      parsed.data.patreonHighlightColor !== undefined;

    if (!isAdmin && !patronActive && touchesSupporterOnlyFields) {
      return errorResponse(403, "Active Patreon status required");
    }

    if (
      parsed.data.patreonProfileBorder !== undefined &&
      parsed.data.patreonProfileBorder !== null
    ) {
      const option = PATREON_BORDER_OPTIONS.find(
        (candidate) => candidate.key === parsed.data.patreonProfileBorder
      );

      if (!option) {
        return errorResponse(400, "Invalid Patreon border option");
      }

      if (option.seasonal && !isAdmin && !isBorderSeasonallyActive(option.key)) {
        return errorResponse(403, "This seasonal border is not currently active");
      }

      const allowedForTier = canUseProfileBorder(option.key, {
        tier: user.patreonTier ?? null,
        isActive: patronActive,
        isAdmin,
      });

      if (!allowedForTier) {
        const requiredTier = getBorderRequiredTier(option);
        if (requiredTier === "supporter-plus-plus") {
          return errorResponse(403, "Champion tier required for this border");
        }
        if (requiredTier === "supporter-plus") {
          return errorResponse(403, "Supporter+ required for animated and frame borders");
        }
        return errorResponse(403, "Active Patreon status required");
      }
    } else if (!isAdmin && !patronActive && parsed.data.patreonProfileBorder === undefined) {
      return errorResponse(403, "Active Patreon status required");
    }

    const update: Record<string, unknown> = {
      updatedAt: new Date(),
    };
    const unset: Record<string, "" | 1> = {};

    if (parsed.data.adsDisabled !== undefined) {
      update.adsDisabled = parsed.data.adsDisabled;
    }
    if (parsed.data.patreonAdPreference !== undefined) {
      update.patreonAdPreference = parsed.data.patreonAdPreference;
      update.adsDisabled = parsed.data.patreonAdPreference === "ad-free";
    }
    if (parsed.data.patreonHighlightColor !== undefined) {
      if (parsed.data.patreonHighlightColor === null) {
        unset.patreonHighlightColor = "";
      } else {
        update.patreonHighlightColor = parsed.data.patreonHighlightColor;
      }
    }
    if (parsed.data.patreonProfileBorder !== undefined) {
      if (parsed.data.patreonProfileBorder === null) {
        unset.patreonProfileBorder = "";
      } else {
        update.patreonProfileBorder = parsed.data.patreonProfileBorder;
      }
    }

    await usersCollection(db).updateOne(
      { _id: userId },
      {
        $set: update,
        ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
      }
    );

    return NextResponse.json({
      success: true,
      adsDisabled: update.adsDisabled ?? user.adsDisabled ?? false,
      patreonAdPreference: parsed.data.patreonAdPreference ?? getPatreonAdPreference(user),
      patreonHighlightColor:
        parsed.data.patreonHighlightColor === undefined
          ? (user.patreonHighlightColor ?? null)
          : parsed.data.patreonHighlightColor,
      patreonProfileBorder:
        parsed.data.patreonProfileBorder === undefined
          ? (user.patreonProfileBorder ?? null)
          : parsed.data.patreonProfileBorder,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
