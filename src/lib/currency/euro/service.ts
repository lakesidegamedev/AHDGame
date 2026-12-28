/**
 * Euro monetary settlement preserves each national financial account and ledger
 * denomination. reconcileEuroMonetaryUnion publishes fixed conversion once and
 * refreshes the policy read caches used by national lending and savings books.
 */
import { COUNTRY_CURRENCY_MAP, getCountryIdForCurrency } from "@/lib/constants/currencies";
import { readIntegrationLadder } from "@/lib/internationalOrganizations/europeanIntegration/ladderService";
import {
  treatyMembers as membersOf,
  type IntegrationLadder,
} from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import type { AnyBulkWriteOperation, Db, Filter } from "mongodb";
import { type CountryId, EU_EUROZONE_MEMBERS } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import type { GameState } from "@/lib/db/types/gameState";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { OrganizationMembership } from "@/lib/db/types/internationalOrganization";
import { resolveGameYear } from "@/lib/era/era";
import {
  planEuroSettlement,
  resolveActiveEuroMonetaryScope,
  type ActiveEuroMonetaryScope,
  type EuroMonetaryUnion,
} from "./rules";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";

export async function loadEuroMonetaryUnion(db: Db): Promise<EuroMonetaryUnion | undefined> {
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { euroMonetaryUnion: 1 } }
  );
  return state?.euroMonetaryUnion;
}

export async function loadActiveEuroMonetaryScope(
  db: Db
): Promise<ActiveEuroMonetaryScope | undefined> {
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { euroMonetaryUnion: 1, eurozoneEnabled: 1, euroAdoptedCountries: 1 } }
  );
  return resolveActiveEuroMonetaryScope(state);
}

/** No financial amounts, principal, receipts or account identities are transferred. */
async function syncEuroMonetaryPolicyMembers(
  db: Db,
  authorityId: string,
  memberCountries: readonly CountryId[]
): Promise<void> {
  const banks = centralBanksCollection(db);
  const authority = await banks.findOne(
    { _id: authorityId },
    {
      projection: {
        primeRate: 1,
        primeRateSmoothed: 1,
        bankReserveRequirement: 1,
        iorbRate: 1,
        forwardGuidance: 1,
      },
    }
  );
  if (!authority || !Number.isFinite(authority.primeRate))
    throw new Error("Euro monetary authority is unavailable");
  const set: Record<string, unknown> = {
    monetaryAuthorityId: authorityId,
    primeRate: authority.primeRate,
  };
  const unset: Record<string, ""> = {};
  for (const field of ["primeRateSmoothed", "bankReserveRequirement", "iorbRate"] as const) {
    if (typeof authority[field] === "number" && Number.isFinite(authority[field]))
      set[field] = authority[field];
    else unset[field] = "";
  }
  if (authority.forwardGuidance) set.forwardGuidance = authority.forwardGuidance;
  else unset.forwardGuidance = "";
  const updates: AnyBulkWriteOperation<CentralBank>[] = [];
  for (const country of memberCountries) {
    const bankId = COUNTRY_CLIENT_CONFIGS[country]?.centralBank.sharedBankId ?? country;
    if (bankId === authorityId) continue;
    updates.push({
      updateOne: {
        filter: { _id: bankId },
        update: { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      },
    });
  }
  if (updates.length) {
    const result = await banks.bulkWrite(updates);
    if (result.matchedCount !== updates.length)
      throw new Error("A national euro financial account is unavailable");
  }
}

export async function syncEuroMonetaryPolicy(db: Db, union: EuroMonetaryUnion): Promise<void> {
  await syncEuroMonetaryPolicyMembers(
    db,
    union.authorityId,
    Object.keys(union.members) as CountryId[]
  );
}

/**
 * Mirrors the authority's policy onto national bank docs on both settled-union and
 * legacy `eurozoneEnabled` worlds. When `authorityId` is given, only mirrors that authority.
 */
export async function syncActiveEuroMonetaryPolicy(db: Db, authorityId?: string): Promise<void> {
  const scope = await loadActiveEuroMonetaryScope(db);
  if (!scope) return;
  if (authorityId !== undefined && authorityId !== scope.authorityId) return;
  await syncEuroMonetaryPolicyMembers(db, scope.authorityId, scope.memberCountries);
}

/** Treaty members that issue their own currency; the rest already use someone else's. */
function currencyTreatyMembers(ladder: IntegrationLadder): CountryId[] {
  return (Object.keys(COUNTRY_CURRENCY_MAP) as CountryId[]).filter(
    (country) =>
      membersOf(ladder, "common_currency").includes(country) &&
      getCountryIdForCurrency(COUNTRY_CURRENCY_MAP[country]) === country
  );
}

/** Optimistic locking preserves an accession's first conversion quote under retries. */
export async function reconcileEuroMonetaryUnion(
  db: Db,
  turn: number
): Promise<EuroMonetaryUnion | undefined> {
  const states = gameStateCollection(db);
  // bounded-cas-retry(maxAttempts=3): Retry only when another accession settled the one stored union first.
  for (let attempt = 0; attempt < 3; attempt++) {
    const state = await states.findOne(
      { _id: "current" },
      {
        projection: {
          eurozoneEnabled: 1,
          euroAdoptedCountries: 1,
          euroMonetaryUnion: 1,
          europeanIntegration: 1,
          europeanLadder: 1,
          preset: 1,
          currentYear: 1,
          currentTurn: 1,
          startingYear: 1,
        },
      }
    );
    if (!state) return undefined;
    const consent = state.euroAdoptedCountries ?? [];
    const ladder = readIntegrationLadder(state);
    const treatyMembers = ladder ? currencyTreatyMembers(ladder) : undefined;
    if (treatyMembers?.length === 0 && !state.euroMonetaryUnion) return undefined;
    if (
      !treatyMembers &&
      !state.euroMonetaryUnion &&
      !state.eurozoneEnabled &&
      !EU_EUROZONE_MEMBERS.every((country) => consent.includes(country))
    )
      return undefined;
    if (
      state.euroMonetaryUnion &&
      (treatyMembers ?? consent).every((country) => state.euroMonetaryUnion?.members[country])
    ) {
      await syncEuroMonetaryPolicy(db, state.euroMonetaryUnion);
      return state.euroMonetaryUnion;
    }
    const [members, rates, banks] = await Promise.all([
      organizationMembershipsCollection(db)
        .find({ organizationId: "EU" }, { projection: { countryId: 1 } })
        .toArray(),
      exchangeRatesCollection(db)
        .find({}, { projection: { currencyCode: 1, rate: 1 } })
        .toArray(),
      centralBanksCollection(db)
        .find({}, { projection: { _id: 1 } })
        .toArray(),
    ]);
    const plan = planEuroSettlement({
      year: resolveGameYear(state) ?? 0,
      turn,
      preset: state.preset ?? DEFAULT_SEED_PRESET,
      europeanMembers: members.map((member) => member.countryId),
      europeanStage: state?.europeanIntegration?.stage,
      consentedCountries: consent,
      treatyMembers,
      rates: Object.fromEntries(rates.map((rate) => [rate.currencyCode, rate.rate])),
      existing: state.euroMonetaryUnion,
      legacyEnabled: state.eurozoneEnabled,
    });
    if (!plan.union) return undefined;
    const bankIds = new Set(banks.map((bank) => bank._id));
    for (const country of Object.keys(plan.union.members) as CountryId[]) {
      if (!bankIds.has(COUNTRY_CLIENT_CONFIGS[country].centralBank.sharedBankId ?? country)) {
        throw new Error(`Euro accession requires the existing national bank for ${country}`);
      }
    }
    if (plan.addedCountries.length > 0) {
      const filter: Filter<GameState> = {
        _id: "current",
        "euroMonetaryUnion.revision": state.euroMonetaryUnion
          ? state.euroMonetaryUnion.revision
          : { $exists: false },
      };
      const result = await states.updateOne(filter, {
        $set: { euroMonetaryUnion: plan.union, eurozoneEnabled: true },
      });
      if (result.matchedCount !== 1) continue;
    }
    // A failed cache write is retried from the stored conversion, never requoted.
    await syncEuroMonetaryPolicy(db, plan.union);
    return plan.union;
  }
  throw new Error("Euro settlement changed concurrently; retry the decision");
}
