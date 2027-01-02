/** What a national question changes outside itself: approval, investors and the government. */
import type { Db, Document } from "mongodb";
import { approvalDeltaUpdate } from "@/lib/approval/rules/adjustment";
import type { CountryId, GovernmentType } from "@/lib/constants/countriesCore";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { governmentLeaderReference } from "@/lib/government/leaderReference";
import { INVESTOR_CONFIDENCE_BASELINE } from "@/lib/nationalization/constants";
import { unformGovernmentAndVacatePM } from "@/lib/turn/parliamentary/primeMinisterVacancy";
import { adjustLeaderConfidence } from "@/lib/turn/rulingPartyConfidence";
import type { NationalEffects } from "./rules/chapters";

/** A president serves a fixed term, so losing the country costs approval instead. */
const PRESIDENT_FALL_APPROVAL = -15;

const currentConfidence = { $ifNull: ["$investorConfidence", INVESTOR_CONFIDENCE_BASELINE] };

/** One decision's effects. Good news never lifts investors above their normal level. */
export async function applyOnce(
  db: Db,
  countryId: CountryId,
  effects: NationalEffects
): Promise<void> {
  if (effects.approval)
    await governmentApprovalsCollection(db).updateOne(
      { _id: countryId },
      approvalDeltaUpdate(effects.approval)
    );
  const confidence = effects.investorConfidence;
  if (!confidence) return;
  const moved: Document = { $add: [currentConfidence, confidence] };
  await federalBudgetCollection(db).updateOne({ countryId }, [
    {
      $set: {
        investorConfidence:
          confidence < 0
            ? { $max: [0, moved] }
            : {
                $max: [currentConfidence, { $min: [INVESTOR_CONFIDENCE_BASELINE, moved] }],
              },
      },
    },
  ]);
}

/**
 * Standing pressure on investors. A negative total holds confidence that far
 * below normal; a positive one only speeds its recovery.
 */
export async function applyStandingConfidence(
  db: Db,
  countryId: CountryId,
  points: number
): Promise<void> {
  if (points === 0) return;
  const next: Document =
    points < 0
      ? {
          $min: [
            currentConfidence,
            {
              $max: [INVESTOR_CONFIDENCE_BASELINE + points, { $subtract: [currentConfidence, 1] }],
            },
          ],
        }
      : {
          $max: [
            currentConfidence,
            {
              $min: [INVESTOR_CONFIDENCE_BASELINE, { $add: [currentConfidence, points / 10] }],
            },
          ],
        };
  await federalBudgetCollection(db).updateOne({ countryId }, [
    { $set: { investorConfidence: next } },
  ]);
}

/** The price of failing a national crisis, in whatever form the country is governed. */
export async function bringDownGovernment(
  db: Db,
  countryId: CountryId,
  governmentType: GovernmentType,
  turn: number
): Promise<void> {
  if (governmentType === "presidential") {
    await applyOnce(db, countryId, { approval: PRESIDENT_FALL_APPROVAL });
    return;
  }
  if (governmentType === "onePartyState") {
    const leader = governmentLeaderReference(
      await governmentFormationsCollection(db).findOne({ _id: countryId })
    );
    if (leader)
      await adjustLeaderConfidence(db, countryId, leader, -100, "Failed a national crisis", turn);
    return;
  }
  await unformGovernmentAndVacatePM(db, countryId, new Date(), { reason: "no-confidence" });
}
