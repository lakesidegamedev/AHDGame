import type { Db, Filter } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { getLiveLowerChamberSeats } from "@/lib/legislature/lowerChamberSeats";
import { bgAssemblyName, bgAssemblyPartySeats } from "@/lib/countries/bg/rules/assemblyTransition";
import { getCountryState } from "@/lib/countryState";
import { getExchangeApiKey } from "@/lib/stockExchange/rules/exchangeRegistry";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import type { State } from "@/lib/db/types/state";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { aggregateExchangeTotals } from "@/lib/stockExchange/aggregate";
import { federalSurplus } from "@/lib/budget/federalSurplus";
import { liveNationalGdpUnits, resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { billsCollection } from "@/lib/db/repositories/bills";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { stockExchangeSnapshotsCollection } from "@/lib/db/repositories/stockExchangeSnapshots";
import { runtimeConfig } from "@/lib/config/runtime";

const BASE_URL = runtimeConfig.publicBaseUrlOrDefault();
const HISTORY_CAP = 12;

type ActivityBill = Omit<Bill, "status"> & {
  status: Bill["status"] | "floor_vote" | "other_chamber" | "enacted" | "passed";
};

export async function queryCountrySummary(db: Db, country: string) {
  const countryConfig = COUNTRY_CONFIGS[country as CountryId];
  if (!countryConfig) return null;

  const [executive, parties, officials, gfDoc] = await Promise.all([
    electedOfficialsCollection(db).findOne({
      countryId: country,
      officeType: {
        $in: ["president", "prime_minister", "primeMinister", "chancellor", "taoiseach"],
      },
    } as Filter<ElectedOfficial>),
    politicalPartiesCollection(db)
      .find({ countryId: country } as Filter<PoliticalParty>)
      .toArray(),
    electedOfficialsCollection(db)
      .find({
        countryId: country,
        ...(countryHasFeature("bgAdmin", country) ? { officeType: "assemblyDeputy" } : {}),
      } as Filter<ElectedOfficial>)
      .toArray(),
    getGovernmentFormationsCollection(db).findOne({ countryId: country as CountryId }),
  ]);

  const currentLeader = executive
    ? {
        name: executive.characterName ?? null,
        party: executive.party ?? null,
        profileUrl: executive.characterId ? `${BASE_URL}/character/${executive.characterId}` : null,
      }
    : null;

  const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));

  const seatCounts = countryHasFeature("bgAdmin", country)
    ? new Map(Object.entries(bgAssemblyPartySeats(officials)))
    : new Map<string, number>();
  if (!countryHasFeature("bgAdmin", country))
    for (const official of officials) {
      if (official.party) seatCounts.set(official.party, (seatCounts.get(official.party) ?? 0) + 1);
    }
  const totalSeats = countryHasFeature("bgAdmin", country)
    ? await getLiveLowerChamberSeats(db, "BG")
    : officials.length;

  const legislatureComposition = [...seatCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([partySeqId, seats]) => {
      const p = partyMap.get(partySeqId);
      return {
        partyId: p?._id?.toString() ?? partySeqId,
        partyName: p?.name ?? partySeqId,
        partyColor: p?.color ?? "#666666",
        seats,
        seatPct: totalSeats > 0 ? Math.round((seats / totalSeats) * 1000) / 10 : 0,
      };
    });

  const lastElectionCycle = gfDoc
    ? (((gfDoc as Record<string, unknown>).cycle as number | undefined) ?? null)
    : null;

  // Public API exposes runtime governmentType so a post-Stage-4 country
  // shows its new regime.
  const runtime = await getCountryState(db, country as CountryId);
  return {
    found: true,
    countryId: country,
    name: countryConfig.name,
    governmentType: runtime.governmentType,
    population:
      "population" in countryConfig &&
      (typeof countryConfig.population === "number" || countryConfig.population === null)
        ? countryConfig.population
        : undefined,
    currentLeader,
    legislatureComposition,
    lastElectionCycle,
  };
}

export async function queryCountryEconomy(db: Db, country: string) {
  const countryConfig = COUNTRY_CONFIGS[country as CountryId];
  if (!countryConfig) return null;

  const exchangeApiKey = getExchangeApiKey(country as CountryId);

  const [centralBank, snapshot, budget, states] = await Promise.all([
    centralBanksCollection(db).findOne({ countryId: country } as Filter<CentralBank>),
    exchangeApiKey
      ? stockExchangeSnapshotsCollection(db).findOne({
          _id: exchangeApiKey,
        })
      : Promise.resolve(null),
    federalBudgetCollection(db).findOne(
      { _id: getNationalBudgetId(country as CountryId) },
      {
        projection: {
          countryId: 1,
          currencyCode: 1,
          gdp: 1,
          gdpSmoothed: 1,
          debtToGdpRatio: 1,
          creditRating: 1,
          "debt.principal": 1,
          "revenue.total": 1,
          "spending.total": 1,
          "economicFactors.inflationRate": 1,
          "economicFactors.gdpGrowth": 1,
          investorConfidence: 1,
        },
      }
    ),
    statesCollection<Pick<State, "population" | "gdp">>(db)
      .find({ countryId: country }, { projection: { population: 1, gdp: 1 } })
      .toArray(),
  ]);

  const rateHistory = (centralBank?.interestRateHistory ?? []).slice(-HISTORY_CAP);
  const inflationHistory = (centralBank?.inflationHistory ?? []).slice(-HISTORY_CAP);
  const gdpGrowthHistory = (centralBank?.gdpGrowthHistory ?? []).slice(-HISTORY_CAP);

  // `centralBanks.inflationHistory` is a per-turn COPY of this budget field
  // (interestRateSnapshot.ts), so the budget is the source and the history is a
  // chart series. Reading the copy returned null for the three countries that
  // hold a budget but no central bank, while the site showed a real rate.
  const budgetInflation = budget?.economicFactors?.inflationRate;
  const latestInflation =
    typeof budgetInflation === "number" && Number.isFinite(budgetInflation)
      ? budgetInflation
      : (inflationHistory.at(-1)?.rate ?? null);
  // Same rule for growth: the budget figure is live (it moves at the :30 half
  // tick too), the history is the hourly series.
  const budgetGdpGrowth = budget?.economicFactors?.gdpGrowth;
  const latestGdpGrowth =
    typeof budgetGdpGrowth === "number" && Number.isFinite(budgetGdpGrowth)
      ? budgetGdpGrowth
      : (gdpGrowthHistory.at(-1)?.rate ?? null);

  // Anchored totals, matching the stock market page and the Economy page card.
  // The raw sum added currencies together. See lib/stockExchange/aggregate.
  const listings = snapshot?.listings ?? [];
  const totals = aggregateExchangeTotals(listings);

  const stockMarket = {
    totalMarketCap: totals.marketCap,
    change1h: Math.round(totals.weightedChange1h * 100) / 100,
    change24h: Math.round(totals.weightedChange24h * 100) / 100,
    exchange: snapshot?.exchangeName ?? countryConfig.exchangeName ?? null,
  };
  const population = states.reduce(
    (sum, state) =>
      sum +
      (typeof state.population === "number" && Number.isFinite(state.population)
        ? state.population
        : 0),
    0
  );
  const liveGdp = liveNationalGdpUnits(states);
  const gdp = liveGdp > 0 ? liveGdp : (budget?.gdp ?? null);
  const budgetBalance = budget ? federalSurplus(budget) : null;
  const ratioGdp = budget ? resolveRatioGdp(budget) : 0;

  return {
    found: true,
    countryId: country,
    primeRate: centralBank?.primeRate ?? null,
    inflation: latestInflation,
    gdpGrowth: latestGdpGrowth,
    currencyCode: budget ? (resolveCountryCurrencyCode(budget) ?? null) : null,
    population: population > 0 ? population : null,
    gdp,
    gdpPerCapita: population > 0 && gdp != null ? Math.round(gdp / population) : null,
    debt: budget
      ? {
          principal: budget.debt?.principal ?? null,
          debtToGdpRatio: budget.debtToGdpRatio ?? null,
          creditRating: budget.creditRating ?? null,
        }
      : null,
    budgetBalance,
    budgetBalancePctGdp:
      budgetBalance != null && ratioGdp > 0
        ? Math.round((budgetBalance / ratioGdp) * 10_000) / 100
        : null,
    investorConfidence: budget?.investorConfidence ?? null,
    chair: centralBank?.chairCharacterName
      ? {
          name: centralBank.chairCharacterName,
          profileUrl: centralBank.chairCharacterId
            ? `${BASE_URL}/character/${centralBank.chairCharacterId}`
            : null,
        }
      : null,
    rateHistory: rateHistory.map((s) => ({ turn: s.turn, rate: s.rate })),
    inflationHistory: inflationHistory.map((s) => ({ turn: s.turn, rate: s.rate })),
    gdpGrowthHistory: gdpGrowthHistory.map((s) => ({ turn: s.turn, rate: s.rate })),
    stockMarket,
  };
}

export async function queryLegislature(db: Db, country: string) {
  const countryConfig = COUNTRY_CONFIGS[country as CountryId];
  if (!countryConfig) return null;

  const chamberName = countryConfig.legislature;
  const bgAssembly = countryHasFeature("bgAdmin", country)
    ? await Promise.all([
        getGameStatePreset(db),
        countryGameStatesCollection<{
          _id: string;
          bgOrdinaryAssemblySinceTurn?: number;
          bgGrandAssemblyContinuationSinceTurn?: number;
          bgConstitution1991SinceTurn?: number;
          bgGrandAssemblyDissolutionSinceTurn?: number;
        }>(db).findOne(
          { _id: "BG" },
          {
            projection: {
              bgOrdinaryAssemblySinceTurn: 1,
              bgGrandAssemblyContinuationSinceTurn: 1,
              bgConstitution1991SinceTurn: 1,
              bgGrandAssemblyDissolutionSinceTurn: 1,
            },
          }
        ),
      ])
    : null;

  const [officials, parties, pendingBills, recentlyPassed] = await Promise.all([
    electedOfficialsCollection(db)
      .find({
        countryId: country,
        ...(countryHasFeature("bgAdmin", country) ? { officeType: "assemblyDeputy" } : {}),
      } as Filter<ElectedOfficial>)
      .toArray(),
    politicalPartiesCollection(db)
      .find({ countryId: country } as Filter<PoliticalParty>)
      .toArray(),
    billsCollection<ActivityBill>(db)
      .find({
        countryId: countryConfig.id,
        status: { $in: ["floor_vote", "other_chamber"] },
      })
      .sort({ proposedAt: -1 })
      .limit(5)
      .toArray(),
    billsCollection<ActivityBill>(db)
      .find({
        countryId: countryConfig.id,
        status: { $in: ["enacted", "passed"] },
      })
      .sort({ enactedAt: -1 })
      .limit(5)
      .toArray(),
  ]);

  const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));
  const seatCounts = countryHasFeature("bgAdmin", country)
    ? new Map(Object.entries(bgAssemblyPartySeats(officials)))
    : new Map<string, number>();
  if (!countryHasFeature("bgAdmin", country))
    for (const official of officials) {
      if (official.party) seatCounts.set(official.party, (seatCounts.get(official.party) ?? 0) + 1);
    }
  const totalSeats = countryHasFeature("bgAdmin", country)
    ? await getLiveLowerChamberSeats(db, "BG")
    : officials.length;

  const composition = [...seatCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([partySeqId, seats]) => {
      const p = partyMap.get(partySeqId);
      return {
        partyId: p?._id?.toString() ?? partySeqId,
        partyName: p?.name ?? partySeqId,
        partyColor: p?.color ?? "#666666",
        seats,
      };
    });

  return {
    found: true,
    countryId: country,
    chamber: bgAssembly
      ? bgAssemblyName(
          bgAssembly[0],
          bgAssembly[1]?.bgOrdinaryAssemblySinceTurn,
          bgAssembly[1] ?? undefined
        )
      : (chamberName?.lowerChamber?.name ?? "Legislature"),
    totalSeats,
    composition,
    pendingBills: pendingBills.map((b) => ({
      id: b._id.toString(),
      title: b.title,
      status: b.status,
      sponsor: b.sponsorName ?? null,
      scheduledVoteAt: b.votingEndsAt?.toISOString() ?? null,
    })),
    recentlyPassed: recentlyPassed.map((b) => ({
      id: b._id.toString(),
      title: b.title,
      passedAt: b.enactedAt?.toISOString() ?? b.passedOriginAt?.toISOString() ?? null,
      vote: { yes: b.votesFor ?? 0, no: b.votesAgainst ?? 0 },
    })),
  };
}
