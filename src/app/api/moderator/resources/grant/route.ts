import { getGameStateCore } from "@/lib/gameState";
import { loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { moderatorResourcesGrantSchema } from "@/lib/api/schemas/admin";
import { withAuditedGrant } from "@/lib/audit/grants/recordGrant";
import { resourceGrantInputs } from "@/lib/audit/grants/rules";
import { createModAuditLog } from "@/lib/modAuditLog";

import { ObjectId } from "mongodb";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  buildHomeCurrencyCashGrantSetStage,
  buildCampaignFundsGrantExpression,
} from "@/lib/currency/rules/grantCashBuilder";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";

// POST /api/moderator/resources/grant — Grant resources to players.
// Auth: requireAdmin. Granting money or actions is an admin power; moderators get 403.
// Errors: 400, 403
export async function POST(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;
    const { admin: moderator } = auth;

    const parsed = await parseJsonBody(request, moderatorResourcesGrantSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { characterIds, allPlayers, actions, funds, cashOnHand, currency } = parsed.data;

    const db = await getDb();
    const forexEnabled = await isForexEnabled();
    const preset = (await getGameStateCore(db))?.preset;
    const campaignRates = forexEnabled && funds ? await loadCampaignCurrencyRates(db) : {};

    const setStage: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    if (actions !== undefined && actions !== 0) {
      setStage.actions = { $add: ["$actions", actions] };
    }
    if (funds !== undefined && funds !== 0) {
      if (forexEnabled) {
        setStage.funds = { $add: [{ $ifNull: ["$funds", 0] }, funds] };
        setStage["currencyBalances.campaign"] = buildCampaignFundsGrantExpression(
          funds,
          campaignRates,
          preset
        );
      } else {
        setStage.funds = { $add: [{ $ifNull: ["$funds", 0] }, funds] };
      }
    }
    if (cashOnHand !== undefined && cashOnHand !== 0) {
      if (forexEnabled) {
        if (currency) {
          // Grant specific currency literal to all targeted characters.
          // No FX conversion — amount is interpreted as already denominated in `currency`.
          setStage[`currencyBalances.personal.${currency}`] = {
            $add: [{ $ifNull: [`$currencyBalances.personal.${currency}`, 0] }, cashOnHand],
          };
        } else {
          // Converts cashOnHand (internal USD-equivalent units, rate 1.0) to each
          // character's home currency at live FX so every country gets equal real value.
          // Accumulate per currency, not per country, so shared currencies (EUR: DE + IE)
          // sum into one bucket instead of clobbering each other.
          const rateDocs = await exchangeRatesCollection(db).find({}).toArray();
          const rateByCountry = new Map<string, number>(
            rateDocs.map((r) => [r._id as string, r.rate])
          );
          Object.assign(
            setStage,
            buildHomeCurrencyCashGrantSetStage(cashOnHand, rateByCountry, preset)
          );
        }
      } else {
        setStage.cashOnHand = { $add: [{ $ifNull: ["$cashOnHand", 0] }, cashOnHand] };
      }
    }

    const resourceParts: string[] = [];
    if (actions !== undefined && actions !== 0) {
      resourceParts.push(`${actions > 0 ? "+" : ""}${actions} actions`);
    }
    if (funds !== undefined && funds !== 0) {
      resourceParts.push(
        `${funds > 0 ? "+" : "-"}₳${Math.abs(funds).toLocaleString()} campaign funds (auto-converted → home currency)`
      );
    }
    if (cashOnHand !== undefined && cashOnHand !== 0) {
      const currLabel = currency
        ? `${currency} cash (literal)`
        : "cash on hand (auto-converted ₳ → home currency)";
      resourceParts.push(
        `${cashOnHand > 0 ? "+" : "-"}₳${Math.abs(cashOnHand).toLocaleString()} ${currLabel}`
      );
    }
    const resourceDesc = resourceParts.join(", ");

    let affectedCount = 0;
    await withAuditedGrant(
      db,
      resourceGrantInputs(parsed.data, moderator.userId, `Control panel grant: ${resourceDesc}`),
      async () => {
        if (allPlayers) {
          const result = await charactersCollection(db).updateMany({}, [{ $set: setStage }]);
          affectedCount = result.modifiedCount;
        } else {
          const ids = characterIds ?? [];
          const objectIds = ids.map((id: string) => new ObjectId(id));

          const result = await charactersCollection(db).updateMany({ _id: { $in: objectIds } }, [
            { $set: setStage },
          ]);
          affectedCount = result.modifiedCount;
        }
      }
    );

    await createModAuditLog({
      moderatorId: moderator.userId,
      moderatorName: moderator.username,
      action: "grant_resources",
      details: `Granted ${resourceDesc} to ${allPlayers ? "all players" : `${affectedCount} player(s)`}`,
    });

    return NextResponse.json({
      success: true,
      message: `Successfully granted ${resourceDesc} to ${affectedCount} player(s)`,
      affectedCount,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
