import { recordedHistoryWindow } from "@/lib/corporations/rules/historyCurrency";
import { loadNationalGdpPerCapita } from "@/lib/campaigns/nationalGdpBasis";
import { resolveCampaignPriceLevel } from "@/lib/campaigns/rules/priceLevel";
import { loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";
import { NextResponse } from "next/server";
import { conditionalJson } from "@/lib/api/conditionalJson";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError } from "@/lib/api/errors";
import { fundraiseYieldAnchor } from "@/lib/actions";
import { calculateFullFundDistribution, getPopulationTier } from "@/lib/utils/fundGeneration";
import { DEFAULT_SEED_PRESET } from "@/lib/db/collections/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { loadSettledGarnishment } from "@/lib/lineOfCredit/statusGarnishment";
import { campaignAnchorToLocal } from "@/lib/campaigns/campaignCurrency";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getTotalPersonalLiquidWealth, getHomeCurrency } from "@/lib/currency/characterFunds";
import {
  loadFxRatesRecord,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { perTurnCouponPayment, BOND_UNIT_FACE_VALUE } from "@/lib/constants/bonds";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { roundMarketingStrength } from "@/lib/utils/formatters";
import { corpNavMarketFields, withoutSharePrice } from "./corpNavMarket";
import { normalizeStatusBarLayout } from "@/lib/statusBar/clientStatusRequest";
import { energyActionLimits } from "@/lib/stats/statDrift";
import { STAT_MIN } from "@/lib/stats/statsConstants";
import { unionContributionIncomePerTurn } from "@/lib/unions/unionContributionIncome";
import {
  computeBonusActions,
  computeClosenessScalar,
  DEFAULT_PARTY_INFLUENCE_MAX_BONUS,
  DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER,
} from "@/lib/turn/partyInfluenceTurn";
import { loadDividendsReceived } from "@/lib/character/dividendsReceived";
import {
  cabinetOfficeTypeForCountry,
  resolveOfficeActionBonus,
} from "@/lib/actions/officeActionBonus";
import type { CountryId } from "@/lib/constants/countries";

import { buildTurnBriefing } from "@/lib/client/turnBriefing";
import { resolveCharacterAvatarUrl } from "@/lib/character/avatarUrl";
import { loadWidgetExtras } from "@/lib/client/widgetExtras";
import { buildWidgetPerTurn, type WidgetPerTurn } from "@/lib/client/widgetFigures";
import { getRoundedPublicMarketCap } from "@/lib/corporations/marketQuote";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { usersCollection } from "@/lib/db/repositories/users";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import type { Document } from "mongodb";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";

function noCharacterResponse() {
  return NextResponse.json(
    { status: "no-character" },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

// GET /api/client-status — Returns status bar enrichment data (funds, corp, election stats, income).
// Auth: requireBasicAuth
// Errors: 401
export async function handleClientStatus(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const params = new URL(request.url).searchParams;
    const requestedLayout = normalizeStatusBarLayout(params.get("layout"));
    // The phone widgets also show the turn clock and inbox counts.
    const includeWidgetExtras = params.get("widgets") === "1";
    const includeCorp =
      requestedLayout === "standard" || requestedLayout === "corp" || requestedLayout === "full";
    const includeCorpMarket = requestedLayout === "corp" || requestedLayout === "full";
    const includeElection = requestedLayout === "elections" || requestedLayout === "full";
    // Minimal hides every chip, so it needs identity + wallet scalars only.
    // Skipping dividends, bonds, union/campaign income, office/chair/party
    // bonuses, corp nav and election stats removes ~10 queries per poll.
    const includeChipData = requestedLayout !== "minimal";

    const userId = auth.user.userId;
    const db = await getDb();

    const [user, forexEnabled, preset] = await Promise.all([
      // Projected: only the character-selection fields below are read.
      usersCollection(db).findOne(
        { _id: new ObjectId(userId) },
        {
          projection: {
            activeCharacterId: 1,
            activeCharacterType: 1,
            activeImperialCharacterId: 1,
            discordId: 1,
            discordAvatar: 1,
            ...(includeWidgetExtras ? { notificationPreferences: 1 } : {}),
          },
        }
      ),
      isForexEnabled(),
      gameStateCollection<{ _id: string; preset?: string }>(db)
        .findOne({ _id: "current" }, { projection: { preset: 1 } })
        .then((gs) => gs?.preset ?? DEFAULT_SEED_PRESET),
    ]);
    // A failed count leaves the widget fields out rather than failing the poll.
    const widgetExtras = includeWidgetExtras
      ? loadWidgetExtras(db, new ObjectId(userId), user?.notificationPreferences).catch(() => null)
      : Promise.resolve(null);
    const forexRates = forexEnabled ? await loadFxRatesRecord(db) : undefined;

    // Check for imperial mode first
    const isImperialMode =
      user?.activeCharacterType === "imperial" && !!user?.activeImperialCharacterId;

    if (isImperialMode) {
      const imperial = await imperialCharactersCollection(db).findOne({
        _id: user!.activeImperialCharacterId!,
        userId: new ObjectId(userId),
      });
      if (!imperial) return noCharacterResponse();

      // Imperial characters: corporation, dividend income, bond income — no elections/offices
      const [ceoCorp, dividendCorps, holderBonds] = await Promise.all([
        includeCorp
          ? corporationsCollection(db).findOne(
              { ceoId: imperial._id, ceoType: "imperial", ceoVacant: { $ne: true } },
              {
                projection: {
                  _id: 1,
                  sequentialId: 1,
                  name: 1,
                  logoUrl: 1,
                  tickerSymbol: 1,
                  sharePrice: 1,
                  isPrivate: 1,
                  liquidCapital: 1,
                  liquidCurrencyCode: 1,
                  marketingStrength: 1,
                  ceoSalary: 1,
                  countryId: 1,
                  totalShares: 1,
                },
              }
            )
          : Promise.resolve(null),
        includeChipData
          ? corporationsCollection(db)
              .find({
                "shareholders.imperialCharacterId": imperial._id,
              })
              .project<{
                _id: ObjectId;
                sequentialId?: number;
                name: string;
                logoUrl?: string;
                tickerSymbol?: string;
                sharePrice: number;
                isPrivate?: boolean;
                dividendRate: number;
                totalShares: number;
                liquidCurrencyCode?: string;
                countryId?: string;
                shareholders: {
                  imperialCharacterId?: ObjectId;
                  characterId?: ObjectId;
                  shares: number;
                }[];
              }>({
                _id: 1,
                sequentialId: 1,
                name: 1,
                logoUrl: 1,
                tickerSymbol: 1,
                sharePrice: 1,
                isPrivate: 1,
                dividendRate: 1,
                totalShares: 1,
                liquidCurrencyCode: 1,
                countryId: 1,
                shareholders: 1,
              })
              .toArray()
          : Promise.resolve([]),
        includeChipData
          ? bondsCollection(db)
              .find({
                "holders.imperialCharacterId": imperial._id,
                matured: false,
                defaulted: false,
              })
              .project<{
                couponRate: number;
                currencyCode?: string;
                countryId?: string;
                holders: { imperialCharacterId?: ObjectId; units: number }[];
              }>({ couponRate: 1, currencyCode: 1, countryId: 1, holders: 1 })
              .toArray()
          : Promise.resolve([]),
      ]);

      // Dividends actually credited on the newest payout turn, the same figure
      // the web masthead shows. Only treat them as last-turn income when that
      // payout turn is the current turn; an old payout is still shown in the
      // profile with its turn, not as recurring income in the status bar.
      const imperialTurn = (
        await gameStateCollection(db).findOne(
          { _id: "current" },
          { projection: { currentTurn: 1 } }
        )
      )?.currentTurn;
      const dividendsReceived = await loadDividendsReceived(db, imperial._id);
      const dividendIncomePerTurn =
        typeof imperialTurn === "number" && dividendsReceived?.turn === imperialTurn
          ? dividendsReceived.amountAnchor
          : 0;

      // Cross-bond coupon accumulator. Each bond contributes LOCAL in
      // `bond.currencyCode` (Task-18B); anchor-normalize before summing so the
      // status-bar "bondIncome" figure is coherent ₳ for a holder with bonds
      // in multiple currencies. Pre-fix raw sum mixed currencies silently.
      // (Site 25, imperial branch)
      let bondIncomePerTurn = 0;
      for (const bond of holderBonds) {
        const holder = bond.holders?.find(
          (h) => h.imperialCharacterId?.toString() === imperial._id.toString()
        );
        if (!holder?.units) continue;
        const bondCcy = (bond.currencyCode ??
          (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP
            ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
            : undefined)) as CurrencyCode | undefined;
        const bondFxRate = bondCcy && forexRates ? forexRates[bondCcy] : undefined;
        const couponLocal =
          perTurnCouponPayment(bond.couponRate, BOND_UNIT_FACE_VALUE) * holder.units;
        bondIncomePerTurn +=
          bondCcy && bondFxRate && bondFxRate > 0 ? couponLocal / bondFxRate : couponLocal;
      }
      const marketWatch = dividendCorps
        .map((corp) => {
          const holding = corp.shareholders.find(
            (shareholder) => shareholder.imperialCharacterId?.toString() === imperial._id.toString()
          );
          return {
            sequentialId: corp.sequentialId ?? null,
            name: corp.name,
            logoUrl: corp.logoUrl,
            tickerSymbol: corp.tickerSymbol,
            sharePrice: corp.sharePrice,
            liquidCurrencyCode: corp.liquidCurrencyCode,
            ownedShares: holding?.shares ?? 0,
            isPrivate: corp.isPrivate === true,
          };
        })
        .filter((corp) => corp.sequentialId != null && corp.ownedShares > 0 && !corp.isPrivate)
        .sort((a, b) => b.ownedShares - a.ownedShares)
        .slice(0, 5);

      let corpNav: {
        sequentialId: number;
        name: string;
        logoUrl?: string;
        tickerSymbol?: string;
        isPrivate?: boolean;
        sharePrice?: number;
        priceChange1h?: number;
        liquidCapital: number;
        liquidCurrencyCode?: string;
        marketingStrength: number;
        ceoSalary: number;
        marketCap?: number | null;
        history: {
          turn: number;
          sharePrice?: number;
          marketingStrength: number;
          liquidCapital: number;
          marketCap?: number;
        }[];
      } | null = null;

      if (ceoCorp?.sequentialId != null) {
        const [rawHistoryDocs] = includeCorpMarket
          ? await Promise.all([
              corporationHistoryCollection(db)
                .find({ corporationId: ceoCorp._id })
                .sort({ turn: -1 })
                .limit(12)
                .project<{
                  turn: number;
                  sharePrice: number;
                  marketingStrength: number;
                  liquidCapital: number;
                  marketCap?: number;
                  currencyCode?: string;
                  fxRateAtWrite?: number;
                }>({
                  turn: 1,
                  currencyCode: 1,
                  fxRateAtWrite: 1,
                  sharePrice: 1,
                  marketingStrength: 1,
                  liquidCapital: 1,
                  // The widgets show the market cap change over the latest turn.
                  ...(includeWidgetExtras ? { marketCap: 1 } : {}),
                })
                .toArray(),
            ])
          : [[]];
        const code = resolveCorpLiquidCurrencyCode(ceoCorp);
        const historyDocs = recordedHistoryWindow(
          rawHistoryDocs,
          code,
          code ? (forexRates?.[code] ?? Number.NaN) : Number.NaN,
          ["sharePrice", "liquidCapital", "marketCap"]
        );
        historyDocs.reverse();
        corpNav = {
          sequentialId: ceoCorp.sequentialId,
          name: ceoCorp.name,
          logoUrl: ceoCorp.logoUrl,
          tickerSymbol: ceoCorp.tickerSymbol,
          ...corpNavMarketFields(ceoCorp, historyDocs, includeCorpMarket),
          liquidCapital: ceoCorp.liquidCapital,
          liquidCurrencyCode: ceoCorp.liquidCurrencyCode,
          marketingStrength: roundMarketingStrength(ceoCorp.marketingStrength ?? 0),
          ceoSalary: ceoCorp.ceoSalary ?? 0,
          ...(includeWidgetExtras && !ceoCorp.isPrivate
            ? { marketCap: corpMarketCap(ceoCorp) }
            : {}),
          history: ceoCorp.isPrivate ? historyDocs.map(withoutSharePrice) : historyDocs,
        };
      }

      return NextResponse.json(
        {
          name: imperial.name,
          avatarUrl: resolveCharacterAvatarUrl(imperial, user) ?? undefined,
          actions: 0,
          funds: 0,
          campaignFundsStored: 0,
          cashOnHand: getTotalPersonalLiquidWealth(imperial, forexEnabled, forexRates),
          personalHomeLiquid: getTotalPersonalLiquidWealth(
            imperial,
            forexEnabled,
            undefined,
            preset
          ),
          homeCurrency: getHomeCurrency(imperial, preset),
          projectedIncome: 0,
          campaignIncomeBreakdown: null,
          donorBaseLevel: 0,
          politicalInfluence: 0,
          favorability: 0,
          currentOfficeType: null,
          isCentralBankChair: false,
          chairActionBonus: 0,
          baseActionsPerTurn: 4,
          officeActionBonus: 0,
          bonusActionsFromParty: 0,
          dividendIncome: Math.round(dividendIncomePerTurn),
          bondIncome: Math.round(bondIncomePerTurn),
          corpNav,
          electionStats: null,
          turnBriefing: buildTurnBriefing(corpNav, null),
          marketWatch,
          isImperial: true,
          ...(includeWidgetExtras
            ? { perTurn: buildWidgetPerTurn({ corporationHistory: corpNav?.history }) }
            : {}),
          ...(await widgetExtras),
        },
        { headers: { "Cache-Control": "private, no-store" } }
      );
    }

    // Resolve character by activeCharacterId if set (admin multi-character), fallback to userId
    const characterQuery = user?.activeCharacterId
      ? { _id: user.activeCharacterId, userId: new ObjectId(userId) }
      : { userId: new ObjectId(userId) };
    // Minimal layout hides every chip: identity + wallet scalars only, no
    // enrichment queries. Same keys as the full payload so consumers keep
    // their shape; a layout switch refetches with the wider layout.
    if (!includeChipData) {
      const character = await charactersCollection(db).findOne(characterQuery, {
        projection: {
          _id: 1,
          name: 1,
          avatarUrl: 1,
          actions: 1,
          "stats.energy": 1,
          funds: 1,
          cashOnHand: 1,
          countryId: 1,
          "currencyBalances.campaign": 1,
          "currencyBalances.personal": 1,
          donorBaseLevel: 1,
          politicalInfluence: 1,
          favorability: 1,
        },
      });
      if (!character) return noCharacterResponse();

      const { cap: minimalActionCap, threshold: minimalHoardThreshold } = energyActionLimits(
        character.stats?.energy ?? STAT_MIN
      );
      return conditionalJson(
        request,
        {
          id: character._id.toString(),
          characterId: character._id.toString(),
          name: character.name,
          avatarUrl: resolveCharacterAvatarUrl(character, user) ?? undefined,
          actions: character.actions,
          actionCap: minimalActionCap,
          hoardThreshold: minimalHoardThreshold,
          funds: character.currencyBalances?.campaign ?? character.funds ?? 0,
          campaignFundsStored: character.currencyBalances?.campaign ?? character.funds ?? 0,
          cashOnHand: getTotalPersonalLiquidWealth(character, forexEnabled, forexRates),
          personalHomeLiquid: getTotalPersonalLiquidWealth(
            character,
            forexEnabled,
            undefined,
            preset
          ),
          homeCurrency: getHomeCurrency(character, preset),
          projectedIncome: null,
          campaignIncomeBreakdown: null,
          donorBaseLevel: character.donorBaseLevel ?? 0,
          politicalInfluence: character.politicalInfluence ?? 0,
          favorability: character.favorability ?? 0,
          currentOfficeType: null,
          isCentralBankChair: false,
          chairActionBonus: 0,
          baseActionsPerTurn: 4,
          officeActionBonus: 0,
          bonusActionsFromParty: 0,
          dividendIncome: 0,
          bondIncome: 0,
          corpNav: null,
          electionStats: null,
          turnBriefing: buildTurnBriefing(null, null),
          marketWatch: [],
          ...(await widgetExtras),
        },
        { cacheControl: "private, no-cache" }
      );
    }

    // full-read(characters): Enriched layouts use the character across multiple systems.
    const character = await charactersCollection(db).findOne(characterQuery);
    if (!character) return noCharacterResponse();

    // Position tier behind the national influence gain the profile shows. Only
    // the widgets read it; started here so it overlaps the main batch, and a
    // failure leaves that one change unknown instead of failing the poll.
    const hasParty = Boolean(character.party && character.party !== "independent");
    const statePartyKey = `${character.homeState}_${character.party}`;
    const partySeqId =
      hasParty && typeof character.party === "string" ? parseInt(character.party, 10) : NaN;

    // Main parallel batch — status bar data (+ home state & party rates for CF income).
    // Preset, campaign rates, chair bank, game config and cabinet seat ride in
    // the same wave instead of trailing as sequential round trips.
    const [
      homeState,
      partyDoc,
      statePartyOrg,
      myCandidate,
      ceoCorp,
      currentOfficial,
      dividendCorps,
      holderBonds,
      unionContribution,
      gameState,
      campaignRates,
      chairBank,
      gameConfigDoc,
      cabinetSeat,
    ] = await Promise.all([
      statesCollection(db).findOne({ _id: character.homeState, countryId: character.countryId }),
      hasParty && !Number.isNaN(partySeqId)
        ? politicalPartiesCollection(db).findOne({
            sequentialId: partySeqId,
            countryId: character.countryId ?? "US",
          })
        : Promise.resolve(null),
      hasParty
        ? statePartyOrgCollection(db).findOne({ _id: statePartyKey })
        : Promise.resolve(null),
      includeElection
        ? electionCandidatesCollection(db).findOne(
            { characterId: character._id, status: "active" },
            { sort: { enteredAt: -1 } }
          )
        : Promise.resolve(null),
      includeCorp
        ? corporationsCollection(db).findOne(
            { ceoId: character._id, ceoVacant: { $ne: true }, imfInstitution: { $ne: true } },
            {
              projection: {
                _id: 1,
                sequentialId: 1,
                name: 1,
                logoUrl: 1,
                tickerSymbol: 1,
                sharePrice: 1,
                isPrivate: 1,
                liquidCapital: 1,
                liquidCurrencyCode: 1,
                marketingStrength: 1,
                ceoSalary: 1,
                countryId: 1,
                totalShares: 1,
              },
            }
          )
        : Promise.resolve(null),
      electedOfficialsCollection(db).findOne(
        { characterId: character._id },
        { projection: { officeType: 1 } }
      ),
      // Dividend income: corps where character is a shareholder with a dividend rate
      corporationsCollection(db)
        .find({ "shareholders.characterId": character._id })
        .project<{
          _id: ObjectId;
          sequentialId?: number;
          name: string;
          logoUrl?: string;
          tickerSymbol?: string;
          sharePrice: number;
          isPrivate?: boolean;
          dividendRate: number;
          totalShares: number;
          liquidCurrencyCode?: string;
          countryId?: string;
          shareholders: { characterId?: ObjectId; shares: number }[];
        }>({
          _id: 1,
          sequentialId: 1,
          name: 1,
          logoUrl: 1,
          tickerSymbol: 1,
          sharePrice: 1,
          isPrivate: 1,
          dividendRate: 1,
          totalShares: 1,
          liquidCurrencyCode: 1,
          countryId: 1,
          shareholders: 1,
        })
        .toArray(),
      // Bond coupon income: active bonds held by character
      bondsCollection(db)
        .find({ "holders.characterId": character._id, matured: false, defaulted: false })
        .project<{
          couponRate: number;
          currencyCode?: string;
          countryId?: string;
          holders: { characterId?: ObjectId; units: number }[];
        }>({ couponRate: 1, currencyCode: 1, countryId: 1, holders: 1 })
        .toArray(),
      unionContributionIncomePerTurn(db, character._id),
      // GDP-baseline era for income math: the world's reset preset, so
      // historical worlds project in their own denomination (issue #798).
      gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { preset: 1, currentTurn: 1 } }
      ),
      loadCampaignCurrencyRates(db),
      centralBanksCollection(db).findOne(
        { chairCharacterId: character._id },
        { projection: { _id: 1 } }
      ),
      gameConfigCollection<{
        _id: string;
        campaignEraPriceLevelEnabled?: boolean;
        chairActionBonus?: number;
        baseActionsPerTurn?: number;
        officeActionBonus?: Record<string, number>;
        partyInfluenceMaxBonus?: number;
        partyInfluencePoolMultiplier?: number;
      }>(db).findOne(
        { _id: "default" },
        {
          projection: {
            campaignEraPriceLevelEnabled: 1,
            chairActionBonus: 1,
            baseActionsPerTurn: 1,
            officeActionBonus: 1,
            partyInfluenceMaxBonus: 1,
            partyInfluencePoolMultiplier: 1,
          },
        }
      ),
      // Cabinet seat (unified collection) — its action bonus stacks on the
      // legislative seat, mirroring actionRefresh.
      cabinetMembersCollection<Document>(db).findOne(
        { characterId: character._id },
        { projection: { countryId: 1 } }
      ),
    ]);

    const statePopulation = homeState?.population ?? 0;
    const stateTaxRate = statePartyOrg?.stateTaxRate ?? 0;
    const nationalTaxRate = partyDoc?.nationalTaxRate ?? 0;
    const statusPreset = gameState?.preset ?? preset;
    const fundDistribution = calculateFullFundDistribution(
      statePopulation,
      character.donorBaseLevel ?? 0,
      character.currentOffice ?? null,
      stateTaxRate,
      nationalTaxRate,
      homeState?.gdp,
      character.countryId,
      character.politicalInfluence ?? 0,
      statusPreset,
      resolveCampaignPriceLevel(gameConfigDoc?.campaignEraPriceLevelEnabled, statusPreset),
      homeState?.gdp === undefined
        ? undefined
        : await loadNationalGdpPerCapita(db, character.countryId ?? "US")
    );
    const populationTier = getPopulationTier(statePopulation);
    // fundDistribution is anchor; campaign funds display in LOCAL at the frozen
    // world-seeded currency basis (same conversion the turn processor deposits), so
    // the tooltip matches the credited amount. Face-formatted client-side (no forex).
    const toCampaignLocal = (anchor: number) =>
      campaignAnchorToLocal(anchor, character.countryId ?? "US", campaignRates, statusPreset);
    const campaignIncomeBreakdown = {
      populationTier,
      baseGen: toCampaignLocal(fundDistribution.baseGeneration),
      donorBonus: toCampaignLocal(fundDistribution.donorBaseBonus),
      officeBonus: toCampaignLocal(fundDistribution.officeBonus),
      unionContribution,
      stateTax: toCampaignLocal(fundDistribution.stateTaxAmount),
      nationalTax: toCampaignLocal(fundDistribution.nationalTaxAmount),
      totalTax: toCampaignLocal(
        fundDistribution.stateTaxAmount + fundDistribution.nationalTaxAmount
      ),
      netPerTurn: toCampaignLocal(fundDistribution.characterReceives) + unionContribution,
    };

    const [dividendsReceived, garnishmentLastTurn] = await Promise.all([
      loadDividendsReceived(db, character._id),
      character.lineOfCredit && typeof gameState?.currentTurn === "number"
        ? loadSettledGarnishment(db, character._id, gameState.currentTurn)
        : Promise.resolve(0),
    ]);
    const dividendIncomePerTurn =
      typeof gameState?.currentTurn === "number" &&
      dividendsReceived?.turn === gameState.currentTurn
        ? dividendsReceived.amountAnchor
        : 0;

    // Cross-bond coupon accumulator. Each bond contributes LOCAL in
    // `bond.currencyCode` (Task-18B); anchor-normalize before summing so the
    // status-bar "bondIncome" figure is coherent ₳ for a holder with bonds in
    // multiple currencies. Pre-fix raw sum mixed currencies silently.
    // (Site 25, character branch)
    let bondIncomePerTurn = 0;
    for (const bond of holderBonds) {
      const holder = bond.holders?.find(
        (h) => h.characterId?.toString() === character._id.toString()
      );
      if (!holder?.units) continue;
      const bondCcy = (bond.currencyCode ??
        (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP
          ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
          : undefined)) as CurrencyCode | undefined;
      const bondFxRate = bondCcy && forexRates ? forexRates[bondCcy] : undefined;
      const couponLocal =
        perTurnCouponPayment(bond.couponRate, BOND_UNIT_FACE_VALUE) * holder.units;
      bondIncomePerTurn +=
        bondCcy && bondFxRate && bondFxRate > 0 ? couponLocal / bondFxRate : couponLocal;
    }
    const marketWatch = dividendCorps
      .map((corp) => {
        const holding = corp.shareholders.find(
          (shareholder) => shareholder.characterId?.toString() === character._id.toString()
        );
        return {
          sequentialId: corp.sequentialId ?? null,
          name: corp.name,
          logoUrl: corp.logoUrl,
          tickerSymbol: corp.tickerSymbol,
          sharePrice: corp.sharePrice,
          liquidCurrencyCode: corp.liquidCurrencyCode,
          ownedShares: holding?.shares ?? 0,
          isPrivate: corp.isPrivate === true,
        };
      })
      .filter((corp) => corp.sequentialId != null && corp.ownedShares > 0 && !corp.isPrivate)
      .sort((a, b) => b.ownedShares - a.ownedShares)
      .slice(0, 5);

    // Conditional: CEO corp sparkline data
    let corpNav: {
      sequentialId: number;
      name: string;
      logoUrl?: string;
      tickerSymbol?: string;
      isPrivate?: boolean;
      sharePrice?: number;
      priceChange1h?: number;
      liquidCapital: number;
      liquidCurrencyCode?: string;
      marketingStrength: number;
      ceoSalary: number;
      marketCap?: number | null;
      history: {
        turn: number;
        sharePrice?: number;
        marketingStrength: number;
        liquidCapital: number;
        marketCap?: number;
      }[];
    } | null = null;

    if (ceoCorp?.sequentialId != null) {
      const [rawHistoryDocs] = includeCorpMarket
        ? await Promise.all([
            corporationHistoryCollection(db)
              .find({ corporationId: ceoCorp._id })
              .sort({ turn: -1 })
              .limit(12)
              .project<{
                turn: number;
                sharePrice: number;
                marketingStrength: number;
                liquidCapital: number;
                marketCap?: number;
                currencyCode?: string;
                fxRateAtWrite?: number;
              }>({
                turn: 1,
                currencyCode: 1,
                fxRateAtWrite: 1,
                sharePrice: 1,
                marketingStrength: 1,
                liquidCapital: 1,
                // The widgets show the market cap change over the latest turn.
                ...(includeWidgetExtras ? { marketCap: 1 } : {}),
              })
              .toArray(),
          ])
        : [[]];
      const code = resolveCorpLiquidCurrencyCode(ceoCorp);
      const historyDocs = recordedHistoryWindow(
        rawHistoryDocs,
        code,
        code ? (forexRates?.[code] ?? Number.NaN) : Number.NaN,
        ["sharePrice", "liquidCapital", "marketCap"]
      );
      historyDocs.reverse();
      corpNav = {
        sequentialId: ceoCorp.sequentialId,
        name: ceoCorp.name,
        logoUrl: ceoCorp.logoUrl,
        tickerSymbol: ceoCorp.tickerSymbol,
        ...corpNavMarketFields(ceoCorp, historyDocs, includeCorpMarket),
        liquidCapital: ceoCorp.liquidCapital,
        liquidCurrencyCode: ceoCorp.liquidCurrencyCode,
        marketingStrength: roundMarketingStrength(ceoCorp.marketingStrength ?? 0),
        ceoSalary: ceoCorp.ceoSalary ?? 0,
        ...(includeWidgetExtras && !ceoCorp.isPrivate ? { marketCap: corpMarketCap(ceoCorp) } : {}),
        history: ceoCorp.isPrivate ? historyDocs.map(withoutSharePrice) : historyDocs,
      };
    }

    // Conditional: election stats for active candidacy
    let electionStats: {
      electionId: string;
      electionType: string;
      countryId: string;
      state: string;
      status: string;
      electionYear: number | null;
      endTurn: number | null;
      isMultiSeat: boolean;
      totalSeats: number | null;
      myVotePct: number;
      marginPct: number | null;
      seatsProjected: number | null;
      history: { turn: number; pct: number; seats: number | null }[];
    } | null = null;

    if (includeElection && myCandidate) {
      const [election, voteTally] = await Promise.all([
        electionsCollection(db).findOne({
          _id: myCandidate.electionId,
          status: { $in: ["upcoming", "active", "completed"] },
        }),
        electionVoteTalliesCollection(db).findOne(
          { electionId: myCandidate.electionId },
          { projection: { totalVotes: 1, seatsEstimate: 1, turnSnapshots: { $slice: -12 } } }
        ),
      ]);

      if (election) {
        const myCandidateKey = myCandidate._id.toString();
        const totalVotes = voteTally?.totalVotes ?? {};
        const totalVotesCast = Object.values(totalVotes).reduce((s, v) => s + v, 0);

        if (totalVotesCast > 0) {
          const myVotes = totalVotes[myCandidateKey] ?? 0;
          const myVotePct = (myVotes / totalVotesCast) * 100;

          const sorted = Object.entries(totalVotes).sort((a, b) => b[1] - a[1]);
          let marginPct: number | null = null;
          if (sorted.length >= 2) {
            const leaderKey = sorted[0][0];
            const leaderPct = (sorted[0][1] / totalVotesCast) * 100;
            const secondPct = (sorted[1][1] / totalVotesCast) * 100;
            marginPct =
              leaderKey === myCandidateKey ? myVotePct - secondPct : myVotePct - leaderPct;
          }

          const seatsProjected =
            (voteTally?.seatsEstimate?.[myCandidateKey] as number | undefined) ?? null;
          const isMultiSeat = !!(election.totalSeats && election.totalSeats > 1);

          const history = (voteTally?.turnSnapshots ?? []).map((snap) => ({
            turn: snap.turn,
            pct: snap.sharesPct?.[myCandidateKey] ?? 0,
            seats: (snap.seatsEstimate?.[myCandidateKey] as number | undefined) ?? null,
          }));

          electionStats = {
            electionId: election._id.toString(),
            electionType: election.electionType,
            countryId: election.countryId,
            state: election.state,
            status: election.status,
            electionYear: election.electionYear ?? null,
            endTurn: election.endTurn ?? null,
            isMultiSeat,
            totalSeats: election.totalSeats ?? null,
            myVotePct,
            marginPct,
            seatsProjected,
            history,
          };
        }
      }
    }

    // Central bank chair status — lives on the bank document, not currentOffice.
    // actionRefresh grants `chairActionBonus` on top of any elected-office bonus.
    // chairBank, gameConfigDoc and cabinetSeat load in the main batch above; the
    // per-office and base-action config lets the StatusBar tooltip render the
    // exact breakdown actionRefresh actually applies, instead of a hardcoded
    // client table that drifts from gameConfig.
    const isCentralBankChair = chairBank != null;
    const chairActionBonus = isCentralBankChair ? (gameConfigDoc?.chairActionBonus ?? 3) : 0;
    // Mirror the floors that actionRefresh applies so the displayed numbers
    // exactly match what the turn processor grants.
    const baseActionsPerTurn = Math.max(gameConfigDoc?.baseActionsPerTurn ?? 0, 4);
    // Chamber leadership and Supreme Court AP ride with the office bonus here;
    // the profile breakdown itemises them.
    const officeActionBonus =
      (character.roleActionBonus ?? 0) +
      resolveOfficeActionBonus({
        currentOfficeType: character.currentOffice?.type,
        electedSeatOfficeType: currentOfficial?.officeType,
        isCabinetMember: cabinetSeat != null,
        cabinetOfficeType: cabinetSeat
          ? cabinetOfficeTypeForCountry((cabinetSeat.countryId ?? character.countryId) as CountryId)
          : undefined,
        officeActionBonus: gameConfigDoc?.officeActionBonus,
        countryId: (character.countryId ?? "US") as CountryId,
      });

    // Bonus actions granted by party-influence share (mirrors profile/page.tsx).
    let bonusActionsFromParty = 0;
    if (hasParty && partyDoc) {
      const closeness = computeClosenessScalar(
        character.policies.economic,
        character.policies.social,
        partyDoc.economicPosition,
        partyDoc.socialPosition
      );
      const poolAgg = await charactersCollection(db)
        .aggregate<{ totalInfluence: number; memberCount: number }>([
          {
            $match: {
              party: character.party,
              countryId: character.countryId ?? "US",
              isBanned: { $ne: true },
            },
          },
          {
            $group: {
              _id: null,
              totalInfluence: { $sum: "$partyInfluence" },
              memberCount: { $sum: 1 },
            },
          },
        ])
        .toArray();
      const totalInfluence = poolAgg[0]?.totalInfluence ?? 0;
      const memberCount = poolAgg[0]?.memberCount ?? 1;
      const poolMultiplier = Math.max(
        gameConfigDoc?.partyInfluencePoolMultiplier ?? 0,
        DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER
      );
      const maxBonus = Math.max(
        gameConfigDoc?.partyInfluenceMaxBonus ?? 0,
        DEFAULT_PARTY_INFLUENCE_MAX_BONUS
      );
      bonusActionsFromParty = computeBonusActions(
        character.partyInfluence ?? 0,
        totalInfluence,
        poolMultiplier * memberCount,
        closeness,
        maxBonus
      );
    }

    // Action cap and hoard threshold scale with the character's Energy stat
    // (engine: actionRefresh.ts → energyActionLimits). Unmigrated characters
    // with no Energy stat fall back to the baseline via STAT_MIN.
    const { cap: actionCap, threshold: hoardThreshold } = energyActionLimits(
      character.stats?.energy ?? STAT_MIN
    );

    let widgetFigures: { nationalInfluence?: number; perTurn?: WidgetPerTurn } = {};
    if (includeWidgetExtras) {
      // The tier the last action refresh granted; absent until a character's
      // first refresh, when the figure is unknown rather than zero.
      const positionNiBonus = character.positionNiBonus ?? null;
      const perTurn = buildWidgetPerTurn({
        character: {
          politicalInfluence: character.politicalInfluence ?? 0,
          politicalInfluenceDecayMultiplier: character.politicalInfluenceDecayMultiplier ?? 1,
          nationalInfluence: character.nationalInfluence ?? 0,
          favorability: character.favorability ?? 50,
          infamy: character.infamy,
          governmentFavorabilityDrain: character.governmentFavorabilityDrain,
          positionNiBonus: positionNiBonus ?? 0,
          fundsPerTurn: campaignIncomeBreakdown.netPerTurn,
        },
        corporationHistory: corpNav?.history,
        electionHistory: electionStats?.history,
      });
      if (positionNiBonus == null) perTurn.nationalInfluence = null;
      widgetFigures = { nationalInfluence: character.nationalInfluence ?? 0, perTurn };
    }

    const statusPayload = {
      id: character._id.toString(),
      characterId: character._id.toString(),
      name: character.name,
      avatarUrl: resolveCharacterAvatarUrl(character, user) ?? undefined,
      actions: character.actions,
      actionCap,
      hoardThreshold,
      // Both fields now expose the LOCAL home-currency balance — the
      // canonical source of truth post-cf-inconsistency-fix.
      funds: character.currencyBalances?.campaign ?? character.funds ?? 0,
      campaignFundsStored: character.currencyBalances?.campaign ?? character.funds ?? 0,
      cashOnHand: getTotalPersonalLiquidWealth(character, forexEnabled, forexRates),
      personalHomeLiquid: getTotalPersonalLiquidWealth(character, forexEnabled, undefined, preset),
      homeCurrency: getHomeCurrency(character, preset),
      // Single source of truth: the same stat-scaled yield the execute shell
      // credits, so the projection can never understate what fundraising pays.
      projectedIncome: toCampaignLocal(fundraiseYieldAnchor(character)),
      campaignIncomeBreakdown,
      donorBaseLevel: character.donorBaseLevel ?? 0,
      politicalInfluence: character.politicalInfluence ?? 0,
      favorability: character.favorability ?? 0,
      currentOfficeType: currentOfficial?.officeType ?? null,
      isCentralBankChair,
      chairActionBonus,
      baseActionsPerTurn,
      officeActionBonus,
      bonusActionsFromParty,
      dividendIncome: Math.round(dividendIncomePerTurn),
      bondIncome: Math.round(bondIncomePerTurn),
      garnishmentLastTurn,
      corpNav,
      electionStats,
      turnBriefing: buildTurnBriefing(corpNav, electionStats),
      marketWatch,
      ...widgetFigures,
      ...(await widgetExtras),
    };
    // Large per-user status payload. Switch from no-store to a private ETag:
    // stays private (never shared-cached, no cross-user key), but a bodyless
    // 304 on unchanged polls removes the biggest single recurring egress cost.
    return conditionalJson(request, statusPayload, { cacheControl: "private, no-cache" });
  } catch (error) {
    return handleRouteError(error);
  }
}

/** Live market cap in the corporation's currency, or null without a share count. */
function corpMarketCap(corp: { sharePrice?: number; totalShares?: number }): number | null {
  const totalShares = corp.totalShares;
  if (totalShares == null || !Number.isFinite(totalShares) || totalShares <= 0) return null;
  const marketCap = getRoundedPublicMarketCap(corp, totalShares);
  return Number.isFinite(marketCap) ? marketCap : null;
}
