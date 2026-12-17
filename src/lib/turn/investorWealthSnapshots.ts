import { loadUnpaidIncomeTaxByCharacter } from "@/lib/budget/playerIncomeTaxSummary";
/**
 * Investor-ranking and wealth-list snapshots. Split out of
 * stockExchangeSnapshot.ts (pure code motion) - both are re-exported from that
 * module so existing import paths keep working. Runs once per turn after
 * corporation processing, alongside generateStockExchangeSnapshots.
 */
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type {
  Bond,
  Character,
  Corporation,
  State,
  User,
  WealthListSnapshot,
  WealthListEntry,
} from "@/lib/db/types";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  corpLiquidCapitalToAnchor,
  fillAuthoredEraRates,
  fxRateForCorpFromMap,
  loadValuationFxRates,
} from "@/lib/currency/corporationCapital";
import { authoritativeCurrencyRates } from "@/lib/currency/rules/authoritativeCurrencyRates";
import { getDiscordAvatarUrl } from "@/lib/discord";
import { getPublicShareQuote } from "@/lib/corporations/marketQuote";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import type { CountryId } from "@/lib/constants/countries";
import { ALL_EXCHANGES } from "@/lib/constants/exchangeRegistryTables";
import { isStateRegister } from "@/lib/stockExchange/rules/exchangeRegistry";
import {
  computeCharacterWealth,
  CHARACTER_WEALTH_PROJECTION,
  sumBondValueByCharacter,
  sumStockValueByCharacter,
  withHeldStakeIssuers,
  loadFundValueByCharacter,
} from "@/lib/wealth/computeCharacterWealth";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { characterShareProjection } from "@/lib/corporations/characterShareProjection";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { usersCollection } from "@/lib/db/repositories/users";
import { investorRankingSnapshotsCollection } from "@/lib/db/repositories/investorRankingSnapshots";
import { wealthListHistoryCollection } from "@/lib/db/repositories/wealthListHistory";
import { wealthListSnapshotsCollection } from "@/lib/db/repositories/wealthListSnapshots";

/**
 * Generate pre-computed global investor rankings.
 * Called once per turn after corporation processing.
 */
export async function generateInvestorRankingSnapshot(currentTurn: number, db?: Db): Promise<void> {
  const database = db ?? (await getDb());
  const now = new Date();

  // Fetch all corporations with shareholders. Include currency metadata so we
  // can anchor-normalize per-corp share values before cross-corp summation -
  // same pattern as `generateStockExchangeSnapshots` and `generateWealthList-
  // Snapshots` in this file. Without it, a character holding ¥ + £ + $ corps
  // would have their holdings summed as if the numeric values were identical
  // units, and JP-corp-heavy portfolios would rank dramatically ahead of
  // comparable USD-equivalent wealth.
  const [corporations, fxByCurrency] = await Promise.all([
    corporationsCollection(database)
      .find({ "shareholders.0": { $exists: true } }, { batchSize: 2500 })
      .project<{
        _id: ObjectId;
        shareholders: Array<{ characterId: ObjectId; shares: number }>;
        sharePrice: number;
        liquidCurrencyCode?: CurrencyCode;
        countryId?: string;
      }>({
        _id: 1,
        shareholders: characterShareProjection,
        sharePrice: 1,
        liquidCurrencyCode: 1,
        countryId: 1,
      })
      .toArray(),
    loadValuationFxRates(database),
  ]);

  // Calculate portfolio values for all shareholders (₳-normalized).
  const portfolioValues = new Map<string, number>();
  for (const corp of corporations) {
    const quoteLocal = getPublicShareQuote(corp);
    const corpFxRate = fxRateForCorpFromMap(corp, fxByCurrency);
    const quoteAnchor = corpLiquidCapitalToAnchor(quoteLocal, corp, corpFxRate);
    for (const sh of corp.shareholders ?? []) {
      if (sh.characterId && sh.shares > 0) {
        const charId = sh.characterId.toString();
        const valueAnchor = sh.shares * quoteAnchor;
        portfolioValues.set(charId, (portfolioValues.get(charId) ?? 0) + valueAnchor);
      }
    }
  }

  // Get character names for top investors
  const sortedInvestors = [...portfolioValues.entries()].sort((a, b) => b[1] - a[1]).slice(0, 100); // Top 100 for rankings display

  const topCharacterIds = sortedInvestors.map(([id]) => new ObjectId(id));
  const characters =
    topCharacterIds.length > 0
      ? await charactersCollection(database)
          .find({ _id: { $in: topCharacterIds } })
          .project<{ _id: ObjectId; name: string }>({ _id: 1, name: 1 })
          .toArray()
      : [];
  const charNameMap = new Map(characters.map((c) => [c._id.toString(), c.name]));

  // Build rankings
  const rankings = sortedInvestors.map(([charId, value], idx) => ({
    characterId: charId,
    characterName: charNameMap.get(charId) ?? "Unknown",
    portfolioValue: value,
    rank: idx + 1,
  }));

  // Convert map to record for storage
  const portfolioValuesRecord: Record<string, number> = {};
  for (const [charId, value] of portfolioValues) {
    portfolioValuesRecord[charId] = value;
  }

  // Exclude _id from $set - MongoDB rejects updates that modify the immutable _id field
  // when the document already exists (e.g. persists across game resets).
  await investorRankingSnapshotsCollection(database).updateOne(
    { _id: "global" },
    {
      $set: {
        turn: currentTurn,
        rankings,
        portfolioValues: portfolioValuesRecord,
        createdAt: now,
      },
    },
    { upsert: true }
  );
}

// ─── Wealth list snapshot ────────────────────────────────────────────────────

function resolveCountryId(character: Pick<Character, "countryId">): CountryId {
  return character.countryId as CountryId;
}

function resolveWealthAvatarUrl(
  character: Pick<Character, "avatarUrl">,
  user: Pick<User, "discordId" | "discordAvatar" | "googleAvatar"> | undefined
): string | null {
  const charUrl = character.avatarUrl?.trim();
  if (charUrl) return charUrl;
  const google = user?.googleAvatar?.trim();
  if (google) return google;
  if (user?.discordId) {
    return getDiscordAvatarUrl(user.discordId, user.discordAvatar ?? null);
  }
  return null;
}

async function loadWealthFxRates(
  db: Db,
  forexEnabled: boolean
): Promise<{
  exchangeRates?: Partial<Record<CurrencyCode, number>>;
  fxByCurrency: Map<CurrencyCode, number>;
}> {
  if (!forexEnabled) return { fxByCurrency: await loadValuationFxRates(db) };
  const rows = await exchangeRatesCollection(db)
    .find({}, { projection: { currencyCode: 1, rate: 1 } })
    .toArray();
  // Wallets and debts use live quotes. Holdings also use authored rates for
  // currencies with no live quote, and use the issuer's quote for shared currencies.
  return {
    exchangeRates: Object.fromEntries(rows.map((row) => [row.currencyCode, row.rate])),
    fxByCurrency: await fillAuthoredEraRates(db, authoritativeCurrencyRates(rows)),
  };
}

/**
 * Generate pre-computed wealth list snapshots for all exchanges.
 * Called once per turn (hourly) after corporation processing.
 * Also archives the current snapshot to wealthListHistory for 24h-change lookups.
 */
export async function generateWealthListSnapshots(currentTurn: number, db?: Db): Promise<void> {
  const database = db ?? (await getDb());
  const now = new Date();

  const [forexEnabled, characters] = await Promise.all([
    isForexEnabled(),
    charactersCollection(database)
      .find({}, { batchSize: 10_000 })
      .project<
        Pick<
          Character,
          | "_id"
          | "userId"
          | "name"
          | "avatarUrl"
          | "homeState"
          | "countryId"
          | "cashOnHand"
          | "savingsOnHand"
          | "lineOfCredit"
          | "currencyBalances"
          | "sequentialId"
        >
      >({ ...CHARACTER_WEALTH_PROJECTION })
      .toArray(),
  ]);

  if (characters.length === 0) return;

  // Fetch users for ban check and avatars
  const userIds = [...new Set(characters.map((c) => c.userId.toString()))].map(
    (id) => new ObjectId(id)
  );
  const [users, { exchangeRates, fxByCurrency }] = await Promise.all([
    usersCollection(database)
      .find({ _id: { $in: userIds } })
      .project<Pick<User, "_id" | "isBanned" | "discordId" | "discordAvatar" | "googleAvatar">>({
        _id: 1,
        isBanned: 1,
        discordId: 1,
        discordAvatar: 1,
        googleAvatar: 1,
      })
      .toArray(),
    loadWealthFxRates(database, forexEnabled),
  ]);
  const userMap = new Map(users.map((u) => [u._id.toString(), u]));

  const activeCharacters = characters.filter((c) => {
    const user = userMap.get(c.userId.toString());
    return user?.isBanned !== true;
  });
  if (activeCharacters.length === 0) return;

  const characterIds = activeCharacters.map((c) => c._id);
  const characterIdSet = new Set(characterIds.map((id) => id.toString()));

  const [states, { corporations, heldStakeIssuers }, bonds, fundValueByCharId, incomeTaxDebts] =
    await Promise.all([
      statesCollection(database)
        .find({ _id: { $in: [...new Set(activeCharacters.map((c) => c.homeState))] } })
        .project<Pick<State, "_id" | "name">>({ _id: 1, name: 1 })
        .toArray(),
      corporationsCollection(database)
        .find({
          $or: [
            { "shareholders.characterId": { $in: characterIds } },
            { ceoId: { $in: characterIds } },
          ],
        })
        .sort({ createdAt: -1 })
        .project<
          Pick<
            Corporation,
            | "_id"
            | "name"
            | "ceoId"
            | "ceoVacant"
            | "sharePrice"
            | "shareholders"
            | "liquidCurrencyCode"
            | "countryId"
            | "totalShares"
          >
        >({
          _id: 1,
          name: 1,
          ceoId: 1,
          ceoVacant: 1,
          sharePrice: 1,
          shareholders: 1,
          liquidCurrencyCode: 1,
          countryId: 1,
          totalShares: 1,
        })
        .toArray()
        .then(async (corporations) => ({
          corporations,
          heldStakeIssuers: await withHeldStakeIssuers(database, corporations),
        })),
      bondsCollection(database)
        .find({ matured: false, "holders.characterId": { $in: characterIds } })
        .project<Pick<Bond, "_id" | "holders" | "marketPrice" | "currencyCode" | "countryId">>({
          _id: 1,
          holders: 1,
          marketPrice: 1,
          currencyCode: 1,
          countryId: 1,
        })
        .toArray(),
      loadFundValueByCharacter(database, characterIds, characterIdSet),
      loadUnpaidIncomeTaxByCharacter(database, exchangeRates, characterIds),
    ]);

  const stateNameMap = new Map(states.map((s) => [s._id, s.name]));

  // CEO display name (presentation, not net worth - the shared valuation
  // module deliberately does not carry it).
  const ceoCorpByCharId = new Map<string, string>();
  for (const corp of corporations) {
    const ceoId = corp.ceoId?.toString();
    if (ceoId && !corp.ceoVacant && characterIdSet.has(ceoId) && !ceoCorpByCharId.has(ceoId)) {
      ceoCorpByCharId.set(ceoId, corp.name);
    }
  }

  const stockValueByCharId = sumStockValueByCharacter(
    heldStakeIssuers,
    characterIdSet,
    fxByCurrency
  );
  const bondValueByCharId = sumBondValueByCharacter(bonds, characterIdSet, fxByCurrency);
  // Build the global entry list sorted by totalWealth
  const globalEntries: WealthListEntry[] = activeCharacters
    .map((character) => {
      const charId = character._id.toString();
      const { stockValue, bondValue, portfolioValue, cashValue, locDebtValue, totalWealth } =
        computeCharacterWealth(
          character as Character,
          stockValueByCharId,
          bondValueByCharId,
          forexEnabled,
          exchangeRates,
          fundValueByCharId,
          incomeTaxDebts
        );
      const countryId = resolveCountryId(character);
      const countryName = COUNTRY_CONFIGS[countryId]?.name ?? countryId;
      const user = userMap.get(character.userId.toString());

      return {
        characterId: charId,
        sequentialId: character.sequentialId ?? null,
        name: character.name,
        avatarUrl: resolveWealthAvatarUrl(character, user),
        state: stateNameMap.get(character.homeState) ?? character.homeState,
        country: countryName,
        corporation: ceoCorpByCharId.get(charId) ?? null,
        stockValue,
        bondValue,
        portfolioValue,
        cashValue,
        locDebtValue,
        totalWealth,
        rank: 0, // assigned below
      };
    })
    .sort((a, b) =>
      b.totalWealth !== a.totalWealth ? b.totalWealth - a.totalWealth : a.name.localeCompare(b.name)
    )
    .map((entry, idx) => ({ ...entry, rank: idx + 1 }));

  // Split by exchange - dynamically from registry
  function rankEntries(entries: WealthListEntry[]): WealthListEntry[] {
    return entries.map((e, idx) => ({ ...e, rank: idx + 1 }));
  }

  const snapshots: WealthListSnapshot[] = [
    { _id: "global", turn: currentTurn, entries: globalEntries, createdAt: now },
  ];
  for (const ex of ALL_EXCHANGES) {
    // Command-economy registers have no private investors by construction
    // (marketization level below the command ceiling), so their wealth list is always
    // empty. Writing it would add a wealthListSnapshots upsert AND a
    // wealthListHistory row per register per turn that nothing ever reads -
    // the wealth-list route recomputes on the fly whenever a snapshot is
    // missing OR empty, so the stored empty document is dead weight.
    if (isStateRegister(ex.apiKey)) continue;
    const countryName = COUNTRY_CONFIGS[ex.countryId].name;
    const exchangeEntries = rankEntries(globalEntries.filter((e) => e.country === countryName));
    snapshots.push({ _id: ex.apiKey, turn: currentTurn, entries: exchangeEntries, createdAt: now });
  }

  // Publish the current snapshots and their history for 24h lookups.
  const historyOps: Array<{
    updateOne: {
      filter: { exchange: string; turn: number };
      update: {
        $set: {
          exchange: string;
          turn: number;
          entries: WealthListEntry[];
          createdAt: Date;
        };
      };
      upsert: true;
    };
  }> = [];
  const snapshotOps: Array<{
    updateOne: {
      filter: { _id: string };
      update: { $set: WealthListSnapshot };
      upsert: true;
    };
  }> = [];

  for (const snapshot of snapshots) {
    historyOps.push({
      updateOne: {
        filter: { exchange: snapshot._id, turn: currentTurn },
        update: {
          $set: {
            exchange: snapshot._id,
            turn: currentTurn,
            entries: snapshot.entries,
            createdAt: now,
          },
        },
        upsert: true,
      },
    });
    snapshotOps.push({
      updateOne: {
        filter: { _id: snapshot._id },
        update: { $set: snapshot },
        upsert: true,
      },
    });
  }

  // Vital signs reads the current wealth list as soon as the phase finishes.
  const writes = await Promise.allSettled([
    wealthListHistoryCollection(database).bulkWrite(historyOps),
    wealthListSnapshotsCollection(database).bulkWrite(snapshotOps),
  ]);
  for (const write of writes) {
    if (write.status === "rejected") throw write.reason;
  }
}
