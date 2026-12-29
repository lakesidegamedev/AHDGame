// POST /api/country/[code]/executive/cabinet/[positionId]/setting
// Auth: requireAuth — must be cabinet holder or admin
// Errors: 400, 401, 403, 404
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireConfirmedSecretary } from "@/lib/api/requireConfirmedSecretary";
import { getCabinetMechanics } from "@/lib/constants/cabinetMechanics";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { getCabinetSettingsCollection } from "@/lib/db/collections/cabinetSettings";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import { getGameStateCore } from "@/lib/gameState";
import {
  SETTING_CHANGE_COOLDOWN_TURNS,
  blockedSettingChange,
  requestedSettingCooldownFields,
  stampsForSettingChange,
} from "@/lib/cabinet/settingCooldowns";
import { z } from "zod";
import { withSessionDb } from "@/lib/db/sessionDb";
import { cabinetDirectives } from "@/lib/cabinet/directives/store";
import { fenceDirectiveHead } from "@/lib/cabinet/directives/headFence";
import { getHeadOfGovernmentCharacterId } from "@/lib/api/headOfGovernment";
import { statesCollection } from "@/lib/db/repositories/states";
import { directiveActionChanged } from "@/lib/cabinet/directives/rules";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { isSpecialEconomicZoneOffice } from "@/lib/nationalization/specialEconomicZone";

const settingSchema = z.object({
  tierSetting: z.string().nullable().optional(),
  // Per-key selections for seats carrying extra policy levers (mechanics.tierSettings[]).
  tierSettings: z.record(z.string(), z.string()).optional(),
  targetRegionId: z.string().nullable().optional(),
  targetCountryId: z.string().nullable().optional(),
  aidPriority: z.enum(["economic", "humanitarian", "security"]).nullable().optional(),
  advocacyActive: z.boolean().optional(),
});

interface RouteParams {
  params: Promise<{ code: string; positionId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { code, positionId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }

    const mechanics = getCabinetMechanics(countryId, positionId);
    if (!mechanics) {
      return errorResponse(404, "Unknown cabinet position");
    }

    const parsed = await parseJsonBody(request, settingSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const database = await getDb();
    return await withSessionDb(database, async (db) => {
      const member = await getCabinetMembersCollection(db).findOne({ countryId, positionId });

      // Auth: must be holder or admin
      const isHolder =
        member &&
        member.characterId &&
        auth.user.character &&
        member.characterId.toString() === auth.user.character._id.toString();
      const isAdmin = auth.user.isAdmin;
      if (!isHolder && !isAdmin) {
        return errorResponse(403, "Only the cabinet holder or admin can change settings");
      }

      // A stance is the department's declared policy direction, which is the thing the
      // Senate's confirmation vote is actually about.
      const actingDenied = requireConfirmedSecretary(member, "stance", !!isAdmin);
      if (actingDenied) return actingDenied;

      const gameState = await getGameStateCore(db);
      const currentTurn = gameState?.currentTurn ?? 1;
      const settingsCol = getCabinetSettingsCollection(db);
      const existing = await settingsCol.findOne({ _id: `${countryId}_${positionId}` });

      // Rate limit: each non-toggle lever has its own cooldown. Allocation
      // changes track lastAllocationChangedTurn on a separate route.
      const isToggleOnly =
        parsed.data.advocacyActive !== undefined && Object.keys(parsed.data).length === 1;
      const cooldownFields = requestedSettingCooldownFields(parsed.data);
      const blocked = isToggleOnly
        ? null
        : blockedSettingChange(existing, cooldownFields, currentTurn);
      if (blocked) {
        return errorResponse(
          400,
          `Settings can only be changed once per ${SETTING_CHANGE_COOLDOWN_TURNS} turns. ${blocked.turnsRemaining} turns remaining.`
        );
      }

      // Validate tier setting value
      if (parsed.data.tierSetting && mechanics.tierSetting) {
        const validTiers = mechanics.tierSetting.options.map((o) => o.id);
        if (!validTiers.includes(parsed.data.tierSetting)) {
          return errorResponse(400, "Invalid tier setting");
        }
      }

      // Validate extra-tier selections against their matching config by key
      if (parsed.data.tierSettings) {
        for (const [key, value] of Object.entries(parsed.data.tierSettings)) {
          const cfg = mechanics.tierSettings?.find((t) => t.key === key);
          if (!cfg) {
            return errorResponse(400, `Unknown tier '${key}'`);
          }
          if (!cfg.options.some((o) => o.id === value)) {
            return errorResponse(400, `Invalid selection for tier '${key}'`);
          }
        }
      }

      if (parsed.data.targetCountryId) {
        const enabledCountryIds = await getEnabledCountryIds();
        const validTargetCountryIds = enabledCountryIds.filter(
          (enabledCountryId) => enabledCountryId !== countryId
        );
        if (!validTargetCountryIds.includes(parsed.data.targetCountryId as CountryId)) {
          return errorResponse(
            400,
            "Target country must be player-enabled and different from the home country"
          );
        }
      }

      if (
        parsed.data.targetRegionId !== undefined &&
        isSpecialEconomicZoneOffice(countryId, positionId)
      ) {
        const refusal = await fenceEconomicTurn(db);
        if (refusal) return errorResponse(refusal.status, refusal.error);
      }

      if (parsed.data.targetRegionId) {
        if (!mechanics.regionalTarget)
          return errorResponse(400, "This office has no regional focus");
        const region = await statesCollection(db).updateOne(
          { _id: parsed.data.targetRegionId, countryId },
          { $inc: { cabinetFocusRevision: 1 } }
        );
        if (!region.matchedCount)
          return errorResponse(400, "Target region must belong to this country");
      }

      const update: Record<string, unknown> = {
        countryId,
        positionId,
        characterId: member?.characterId ?? auth.user.character?._id,
        updatedAt: new Date(),
      };

      if (parsed.data.tierSetting !== undefined) update.tierSetting = parsed.data.tierSetting;
      // Merge extra-tier selections by dotted path so levers change independently.
      if (parsed.data.tierSettings) {
        for (const [key, value] of Object.entries(parsed.data.tierSettings)) {
          update[`tierSettings.${key}`] = value;
        }
      }
      if (parsed.data.targetRegionId !== undefined)
        update.targetRegionId = parsed.data.targetRegionId;
      if (parsed.data.targetCountryId !== undefined)
        update.targetCountryId = parsed.data.targetCountryId;
      if (parsed.data.aidPriority !== undefined) update.aidPriority = parsed.data.aidPriority;
      if (parsed.data.advocacyActive !== undefined)
        update.advocacyActive = parsed.data.advocacyActive;
      if (!isToggleOnly) Object.assign(update, stampsForSettingChange(cooldownFields, currentTurn));

      if (isHolder && member?.characterId) {
        const fence = await getCabinetMembersCollection(db).updateOne(
          { _id: member._id, characterId: member.characterId },
          { $inc: { directiveRevision: 1 } }
        );
        if (!fence.matchedCount) return errorResponse(409, "The minister has changed");
      }

      await settingsCol.updateOne(
        { _id: `${countryId}_${positionId}` },
        { $set: update },
        { upsert: true }
      );

      if (isHolder && member?.characterId) {
        const col = cabinetDirectives(db);
        const active = await col.findOne(
          {
            countryId,
            positionId,
            memberId: member._id,
            ministerCharacterId: member.characterId,
            status: "accepted",
          },
          { projection: { _id: 1 } }
        );
        const headId = active ? await getHeadOfGovernmentCharacterId(db, countryId) : null;
        const head = headId ? await fenceDirectiveHead(db, countryId, headId) : null;
        if (head && headId) {
          const accepted = await col
            .find({
              countryId,
              positionId,
              memberId: member._id,
              ministerCharacterId: member.characterId,
              headCharacterId: headId,
              headOffice: head,
              status: "accepted",
            })
            .limit(20)
            .toArray();
          for (const directive of accepted) {
            if (!directiveActionChanged(directive.action, existing, parsed.data, mechanics))
              continue;
            await col.updateOne(
              { _id: directive._id, status: "accepted" },
              { $set: { status: "completed", completedAt: new Date() } }
            );
          }
        }
      }

      return NextResponse.json({ success: true });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
