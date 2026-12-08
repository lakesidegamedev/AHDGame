import { ObjectId, type Db } from "mongodb";
import { runtimeConfig } from "@/lib/config/runtime";
import {
  buildPersonalBalanceInc,
  getHomeCurrency,
  getPersonalBalance,
} from "@/lib/currency/characterFunds";
import { authoritativeCurrencyRates } from "@/lib/currency/rules/authoritativeCurrencyRates";
import { eraRateForCurrency } from "@/lib/currency/rules/currencyRates";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { systemSettingsCollection } from "@/lib/db/repositories/systemSettings";
import { usersCollection } from "@/lib/db/repositories/users";
import { withSessionDb } from "@/lib/db/sessionDb";
import type { Character, ImperialCharacter } from "@/lib/db/types";
import { emitTx } from "@/lib/financialTxLog/emit";
import { getGameStateCore } from "@/lib/gameState";
import { walletStimulusStages, type WalletStimulusStageId } from "./rules";

type WalletCharacter = Pick<
  Character | ImperialCharacter,
  | "_id"
  | "userId"
  | "countryId"
  | "name"
  | "sequentialId"
  | "currencyBalances"
  | "cashOnHand"
  | "updatedAt"
>;

async function loadStimulusWallet(db: Db, userId: ObjectId) {
  const account = await usersCollection(db).findOne(
    { _id: userId, isBanned: { $ne: true }, accountDeletion: { $exists: false } },
    {
      projection: {
        activeCharacterId: 1,
        activeCharacterType: 1,
        activeImperialCharacterId: 1,
        walletStimulusClaims: 1,
      },
    }
  );
  if (!account) return null;
  const projection = {
    countryId: 1,
    name: 1,
    sequentialId: 1,
    currencyBalances: 1,
    cashOnHand: 1,
  };
  if (account.activeCharacterType === "imperial" && account.activeImperialCharacterId) {
    const collection = imperialCharactersCollection<WalletCharacter>(db);
    const character = await collection.findOne(
      { _id: account.activeImperialCharacterId, userId },
      { projection }
    );
    if (character) return { account, character, collection, imperial: true };
  }

  const collection = charactersCollection<
    WalletCharacter & { isSynthetic?: boolean; retiredAt?: Date }
  >(db);
  const character = await collection.findOne(
    {
      userId,
      ...(account.activeCharacterId && { _id: account.activeCharacterId }),
      isSynthetic: { $ne: true },
      retiredAt: { $exists: false },
    },
    { projection }
  );
  return character ? { account, character, collection, imperial: false } : null;
}

type StimulusWallet = NonNullable<Awaited<ReturnType<typeof loadStimulusWallet>>>;

function view(wallet: StimulusWallet, startsAt: number, now: number) {
  return {
    characterId: wallet.character._id.toHexString(),
    stages: walletStimulusStages(startsAt, now, wallet.account.walletStimulusClaims ?? []),
    serverTime: now,
  };
}

export type WalletStimulusView = ReturnType<typeof view>;

export async function loadWalletStimulusStart(db: Db): Promise<number | null> {
  if (runtimeConfig.singleplayer()) return null;
  const settings = await systemSettingsCollection<{ _id: "walletStimulus"; startsAt?: Date }>(
    db
  ).findOne({ _id: "walletStimulus" }, { projection: { startsAt: 1 } });
  const startsAt = settings?.startsAt instanceof Date ? settings.startsAt.getTime() : NaN;
  return Number.isFinite(startsAt) ? startsAt : null;
}

export async function readWalletStimulus(db: Db, userId: string, startsAt: number) {
  const wallet = await loadStimulusWallet(db, new ObjectId(userId));
  return wallet ? view(wallet, startsAt, Date.now()) : null;
}

export async function claimWalletStimulus(
  db: Db,
  userId: string,
  characterId: string,
  stageId: WalletStimulusStageId,
  startsAt: number,
  requestedAt: number
) {
  const uid = new ObjectId(userId);
  return withSessionDb(db, async (db) => {
    const wallet = await loadStimulusWallet(db, uid);
    if (!wallet || !wallet.character._id.equals(characterId)) {
      return { result: "wallet_changed" } as const;
    }
    const { account, character, collection, imperial } = wallet;
    const state = view(wallet, startsAt, requestedAt);
    const stage = state.stages[stageId - 1];
    if (stage.status === "claimed") return { result: "claimed", state } as const;
    if (stage.status !== "available") return { result: "unavailable", state } as const;

    const gameState = await getGameStateCore(db);
    const currency = getHomeCurrency(character, gameState?.preset);
    const quotes = await exchangeRatesCollection(db)
      .find({ currencyCode: currency }, { projection: { currencyCode: 1, rate: 1 } })
      .toArray();
    const rate = quotes.length
      ? authoritativeCurrencyRates(quotes).get(currency)
      : eraRateForCurrency(currency, gameState?.preset);
    if (!rate || !Number.isFinite(rate)) return { result: "rate_unavailable" } as const;
    const amountLocal = stage.amountAnchor * rate;
    const hasCurrencyWallet = character.currencyBalances != null;
    const now = new Date(requestedAt);

    const recorded = await usersCollection(db).updateOne(
      { _id: uid, walletStimulusClaims: { $ne: stageId } },
      { $addToSet: { walletStimulusClaims: stageId } }
    );

    if (recorded.modifiedCount !== 1) throw new Error("Stimulus account changed during claim");

    const credited = await collection.updateOne(
      { _id: character._id, userId: uid },
      {
        $inc: buildPersonalBalanceInc(
          hasCurrencyWallet ? amountLocal : stage.amountAnchor,
          currency,
          hasCurrencyWallet
        ),
        $set: { updatedAt: now },
      }
    );
    if (credited.matchedCount !== 1) throw new Error("Stimulus wallet vanished during credit");

    await emitTx(db, {
      type: "wallet_stimulus",
      turn: gameState?.currentTurn ?? 0,
      createdAt: now,
      subjectType: "character",
      subjectId: character._id,
      subjectName: character.name,
      subjectSequentialId: character.sequentialId,
      amount: amountLocal,
      anchorAmount: stage.amountAnchor,
      currencyCode: currency,
      balanceAfter: hasCurrencyWallet
        ? getPersonalBalance(character, currency, true) + amountLocal
        : undefined,
      meta: { stage: stageId, wallet: "personal", imperial },
    });

    account.walletStimulusClaims = [...(account.walletStimulusClaims ?? []), stageId];
    return { result: "claimed", state: view(wallet, startsAt, requestedAt) } as const;
  });
}
