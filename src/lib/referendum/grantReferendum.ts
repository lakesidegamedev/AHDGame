import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
/**
 * Head-of-government decision on a requested referendum. The Prime Minister (the
 * President in the United States) grants it (opening
 * the campaign) or declines it (cooldown). There is no separate Commons consent
 * vote at this stage — Westminster's legislative consent comes later as a
 * Commons bill at the conversion stage (alongside Ireland's Dáil bill).
 *
 * See the independence-process design.
 */
import type { Db } from "mongodb";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getReferendumCollection } from "@/lib/db/collections/referendum";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { CAMPAIGN_WINDOW_TURNS, DECLINE_COOLDOWN_TURNS } from "@/lib/constants/referendum";
import {
  computeDeclineConsequences,
  validateThresholdOverride,
} from "@/lib/governorOffice/devolution/concessions";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { getNationalStateId } from "@/lib/policy/nationalStateId";
import { announceReferendumDecision } from "@/lib/referendum/referendumWebhooks";
import { recordWireEvent } from "@/lib/referendum/wire";
import { loadBlocMembers, loadPooledDesire } from "@/lib/referendum/blocMembers";
import {
  hostsSovereigntyReferendums,
  referendumDecisionMakerTitle,
  decisionMakerTitleForCountry,
} from "@/lib/referendum/rules/sovereigntyRegions";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";

export type GrantReferendumAction = "grant" | "decline";

export interface GrantReferendumInput {
  countryId: CountryId;
  referendumId: string;
  /** True when the acting character is the country's sitting decision maker (PM or President). */
  isPM: boolean;
  action: GrantReferendumAction;
  /** Turn hosts supply the phase turn; HTTP callers use persisted GameState. */
  currentTurn?: number;
  /** Admin override — bypasses the PM gate. Routes must verify the caller. */
  adminOverride?: boolean;
  /** Optional statutory supermajority/turnout thresholds when granting. */
  yesThresholdPct?: number;
  turnoutThresholdPct?: number;
}

export interface GrantReferendumResult {
  status: number;
  body: { error?: string; campaignCloseTurn?: number; declined?: boolean };
}

export async function grantReferendum(
  db: Db,
  input: GrantReferendumInput
): Promise<GrantReferendumResult> {
  return withSessionDb(db, (transactionDb) => grantReferendumInTransaction(transactionDb, input));
}

async function grantReferendumInTransaction(
  db: Db,
  input: GrantReferendumInput
): Promise<GrantReferendumResult> {
  if (!hostsSovereigntyReferendums(input.countryId)) {
    return { status: 400, body: { error: "This country holds no sovereignty referendums." } };
  }
  if (!input.isPM && input.adminOverride !== true) {
    return {
      status: 403,
      body: {
        error: `Only the ${decisionMakerTitleForCountry(input.countryId)} can decide on a referendum.`,
      },
    };
  }

  if (!ObjectId.isValid(input.referendumId))
    return { status: 400, body: { error: "Invalid referendum ID." } };
  const refs = getReferendumCollection(db);
  const ref = await refs.findOne({ _id: new ObjectId(input.referendumId) });
  // A Prime Minister decides only their own country's referendums.
  if (!ref || ref.countryId !== input.countryId)
    return { status: 404, body: { error: "Referendum not found." } };
  if (ref.status !== "requested") {
    return { status: 400, body: { error: "Referendum is not awaiting a decision." } };
  }

  const currentTurn = input.currentTurn ?? (await getCurrentTurn(db));
  const natKey = { countryId: input.countryId, stateId: getNationalStateId(input.countryId) };
  const officeCol = governorOfficeStateCollection(db);

  if (input.action === "decline") {
    const natOffice = await officeCol.findOne(natKey, {
      projection: { consecutiveDeclines: 1, sovereigntyConcessions: 1, sovereigntyUnrest: 1 },
    });
    const priorDeclines = natOffice?.consecutiveDeclines?.[ref.regionId] ?? 0;
    const hasActiveConcession = (natOffice?.sovereigntyConcessions ?? []).some(
      (c) => c.regionId === ref.regionId && c.status === "active" && c.expiresTurn > currentTurn
    );
    const members = await loadBlocMembers(db, ref.regionId, ref.yesShare);
    const avgDesire = members.reduce((sum, m) => sum + m.desire, 0) / Math.max(1, members.length);
    const impact = computeDeclineConsequences({
      desire: avgDesire,
      consecutiveDeclines: priorDeclines,
      hasActiveConcession,
    });
    await refs.updateOne(
      { _id: ref._id, status: "requested" },
      {
        $set: {
          status: "declined",
          cooldownReadyAtTurn: currentTurn + DECLINE_COOLDOWN_TURNS,
          updatedAt: new Date(),
        },
      }
    );
    await officeCol.updateOne(natKey, {
      $set: {
        [`consecutiveDeclines.${ref.regionId}`]: priorDeclines + 1,
        [`sovereigntyUnrest.${ref.regionId}`]: Math.min(
          100,
          (natOffice?.sovereigntyUnrest?.[ref.regionId] ?? 0) + impact.unrestDelta
        ),
        updatedAt: new Date(),
      },
    });
    if (members.length === 1) {
      const current = members[0].desire;
      await macroMetricsCollection<MacroMetricsDoc>(db).updateOne(
        { _id: ref.regionId },
        {
          $set: {
            "independenceDesire.value": Math.min(100, current + impact.desireBump),
            lastUpdated: new Date(),
          },
        }
      );
    } else {
      await macroMetricsCollection<MacroMetricsDoc>(db).bulkWrite(
        members.map((member) => ({
          updateOne: {
            filter: { _id: member.regionId },
            update: {
              $set: {
                "independenceDesire.value": Math.min(100, member.desire + impact.desireBump),
                lastUpdated: new Date(),
              },
            },
          },
        }))
      );
    }
    await afterCommit(db, () => announceReferendumDecision(ref, "decline").catch(() => {}));
    await recordWireEvent(db, {
      referendumId: ref._id!,
      countryId: ref.countryId,
      regionId: ref.regionId,
      turn: currentTurn,
      kind: "declined",
      summary: impact.requiresEscalationNotice
        ? `The ${referendumDecisionMakerTitle(ref.regionId)} repeatedly declined a high-mandate referendum (+${impact.desireBump} desire).`
        : `The ${referendumDecisionMakerTitle(ref.regionId)} declined the referendum.`,
    }).catch(() => {});
    return { status: 200, body: { declined: true } };
  }

  const thresholdCheck = validateThresholdOverride({
    yesThresholdPct: input.yesThresholdPct,
    turnoutThresholdPct: input.turnoutThresholdPct,
  });
  if (!thresholdCheck.ok) {
    return { status: 400, body: { error: thresholdCheck.error } };
  }

  const closeTurn = currentTurn + CAMPAIGN_WINDOW_TURNS;
  const baseYesShare = (await loadPooledDesire(db, ref.regionId)) ?? ref.yesShare;
  await refs.updateOne(
    { _id: ref._id, status: "requested" },
    {
      $set: {
        status: "granted",
        grantedTurn: currentTurn,
        campaignOpenTurn: currentTurn,
        campaignCloseTurn: closeTurn,
        campaignBaseYesShare: baseYesShare,
        yesShare: baseYesShare,
        ...(thresholdCheck.yesThresholdPct > 50
          ? { yesThresholdPct: thresholdCheck.yesThresholdPct }
          : {}),
        ...(thresholdCheck.turnoutThresholdPct > 0
          ? { turnoutThresholdPct: thresholdCheck.turnoutThresholdPct }
          : {}),
        updatedAt: new Date(),
      },
    }
  );
  await officeCol.updateOne(natKey, {
    $set: { [`consecutiveDeclines.${ref.regionId}`]: 0, updatedAt: new Date() },
  });
  await afterCommit(db, () => announceReferendumDecision(ref, "grant").catch(() => {}));
  await recordWireEvent(db, {
    referendumId: ref._id!,
    countryId: ref.countryId,
    regionId: ref.regionId,
    turn: currentTurn,
    kind: "granted",
    summary: `The ${referendumDecisionMakerTitle(ref.regionId)} granted the referendum.`,
  }).catch(() => {});
  return { status: 200, body: { campaignCloseTurn: closeTurn } };
}
