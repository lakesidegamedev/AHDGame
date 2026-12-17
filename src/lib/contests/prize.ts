import * as Sentry from "@sentry/nextjs";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { afterCommit } from "@/lib/db/sessionDb";
/**
 * Contest cash prize: each paid place is paid its share of the round's prize
 * (placePrizeAnchor) as personal cash in their home currency (payContestPrize), logged as an
 * attributed `contest_prize` mint and announced by notification.
 */
import type { Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { ContestKind } from "@/lib/db/types/contestRound";
import { getCountryIdForCurrency, type CurrencyCode } from "@/lib/constants/currencies";
import { buildPersonalBalanceInc, getHomeCurrency } from "@/lib/currency/characterFunds";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { emitTx } from "@/lib/financialTxLog/emit";
import { onboardingRewardLocalAmount } from "@/lib/onboarding/rules";
import { createNotification } from "@/lib/notifications";
import { placePrizeAnchor } from "./rules";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";

export const CONTEST_KIND_TITLES: Record<ContestKind, string> = {
  corp_growth_small: "Small Business Growth",
  corp_growth_large: "Big Business Growth",
  influence_gain: "National Influence",
  approval_gain: "Government Approval",
  referrals_weekly: "Weekly Referrals",
  legislator_bills: "Legislator of the Week",
  wealth_growth: "Personal Wealth Growth",
  party_growth: "Party Growth",
  rookie_influence: "Rookie of the Week",
  backbench_influence: "Backbencher of the Week",
  favorability_gain: "Public Image",
  governor_approval: "Statehouse Approval",
  kingmaker: "Kingmaker",
  corp_comeback: "Comeback of the Week",
};

const PLACE_LABELS: Record<number, string> = { 2: "second", 3: "third" };

export interface ContestPrizeInput {
  character: Pick<Character, "_id" | "userId" | "name" | "countryId" | "sequentialId">;
  round: { _id: string; kind: ContestKind; roundNumber: number };
  subjectName: string;
  /** Finishing place, 1-based. */
  place: number;
  turn: number;
  preset: string | undefined;
  now: Date;
}

export interface ContestPrizeResult {
  credited: boolean;
  anchorAmount: number;
  localAmount: number;
  currencyCode: CurrencyCode;
}

export async function payContestPrize(
  db: Db,
  input: ContestPrizeInput
): Promise<ContestPrizeResult> {
  return withTurnValueSettlement(
    db,
    "contest-prize",
    input.turn,
    (db) => payContestPrizeWork(db, input),
    { sourceKey: `${input.round._id}:${input.place}:${input.character._id}` }
  );
}

async function payContestPrizeWork(db: Db, input: ContestPrizeInput): Promise<ContestPrizeResult> {
  const { character, round, turn, preset, now } = input;
  const forexEnabled = await isForexEnabled();
  const anchorAmount = placePrizeAnchor(round.kind, input.place, preset);
  const currencyCode = getHomeCurrency(character, preset);
  const rateDoc = forexEnabled
    ? await exchangeRatesCollection(db).findOne({ _id: getCountryIdForCurrency(currencyCode) })
    : null;
  const localAmount = onboardingRewardLocalAmount(
    anchorAmount,
    forexEnabled,
    currencyCode,
    rateDoc?.rate,
    preset
  );

  const credit = await charactersCollection(db).updateOne(
    { _id: character._id },
    {
      $inc: buildPersonalBalanceInc(localAmount, currencyCode, forexEnabled),
      $set: { updatedAt: now },
    }
  );
  if (credit.matchedCount === 0) {
    return { credited: false, anchorAmount, localAmount, currencyCode };
  }

  await emitTx(db, {
    type: "contest_prize",
    turn,
    createdAt: now,
    subjectType: "character",
    subjectId: character._id,
    subjectName: character.name,
    subjectSequentialId: character.sequentialId,
    amount: localAmount,
    currencyCode,
    anchorAmount,
    meta: { roundId: round._id, kind: round.kind, place: input.place },
  });

  await afterCommit(db, async () => {
    try {
      await createNotification({
        userId: character.userId,
        type: "system",
        title: input.place === 1 ? "You won a weekly contest" : "You placed in a weekly contest",
        message:
          input.place === 1
            ? `${input.subjectName} topped the ${CONTEST_KIND_TITLES[round.kind]} contest. Your prize has been added to your personal cash.`
            : `${input.subjectName} finished ${PLACE_LABELS[input.place] ?? `#${input.place}`} in the ${CONTEST_KIND_TITLES[round.kind]} contest. Your prize has been added to your personal cash.`,
        metadata: { roundId: round._id, href: "/contests" },
      });
    } catch (error) {
      Sentry.captureException(error, { tags: { area: "benefit-notification" } });
    }
  });

  return { credited: true, anchorAmount, localAmount, currencyCode };
}
