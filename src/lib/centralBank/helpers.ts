import { getOpeningPolicyRate } from "./rules/openingPolicyRate";
import { loadActiveEuroMonetaryScope } from "@/lib/currency/euro/service";
import { activeEuroPolicyBankId } from "@/lib/currency/euro/rules";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { Db } from "mongodb";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countriesCore";
import {
  COUNTRY_CLIENT_CONFIGS,
  getCountryClientConfig,
} from "@/lib/constants/countryClientConfig";
import { getEraSharedBankId } from "@/lib/countries/eraSharedBanks";
import { INTERNATIONAL_ORGANIZATIONS } from "@/lib/constants/internationalOrganizations";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { OrganizationMembership } from "@/lib/db/types/internationalOrganization";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";

function startingYearForPreset(preset?: string): number | undefined {
  if (preset === "2027-default") return 2027;
  if (preset === "1991-default") return 1991;
  return undefined;
}

export function getBankId(countryId: CountryId, preset?: string): string {
  return (
    getEraSharedBankId(countryId, preset) ??
    COUNTRY_CLIENT_CONFIGS[countryId]?.centralBank.sharedBankId ??
    countryId
  );
}

/**
 * Resolve the active preset's default policy rate, consulting the 2027/1991
 * opening-rate tables so FR and IT use the 2% ECB rate in 2027-default even
 * when falling back without a live centralBanks document.
 */
export function resolveDefaultPrimeRate(countryId: CountryId, preset?: string): number {
  const config = getCountryClientConfig(countryId, preset);
  return getOpeningPolicyRate(
    countryId,
    startingYearForPreset(preset),
    config.centralBank.defaultPrimeRate
  );
}

/**
 * Vacate the committee's chair seat (resignation, dismissal, removal).
 * Clearing only chairCharacterId leaves a stale occupant in fomcBoard that
 * still tables motions and is still displayed. Backdating termExpiresAtTurn
 * lets refreshExpiredSeats vacate the seat and route the vacancy to the
 * selection / nomination pipeline. No-op for banks without a committee.
 */
export async function vacateFomcChairSeat(
  db: Db,
  bankId: string,
  vacatedAtTurn?: number
): Promise<void> {
  await centralBanksCollection(db).updateOne(
    { _id: bankId, "fomcBoard.isChair": true },
    {
      $set: {
        "fomcBoard.$[chair].occupantType": "vacant",
        "fomcBoard.$[chair].characterId": null,
        "fomcBoard.$[chair].characterName": null,
        "fomcBoard.$[chair].nppId": null,
        "fomcBoard.$[chair].appointedByPresidentId": null,
        ...(typeof vacatedAtTurn === "number"
          ? {
              "fomcBoard.$[chair].appointedAtTurn": vacatedAtTurn,
              "fomcBoard.$[chair].termExpiresAtTurn": null,
            }
          : { "fomcBoard.$[chair].termExpiresAtTurn": 0 }),
      },
    },
    { arrayFilters: [{ "chair.isChair": true }] }
  );
}

/**
 * Build a countryId → primeRate lookup from central-bank docs, resolving every
 * configured country through its (possibly shared) bank doc. Bank docs are
 * keyed by bank `_id`, and a shared doc's `countryId` only names the anchor
 * member — e.g. the ECB doc carries `countryId: "DE"`. SCO/WAL resolve through
 * the UK bank. Keying a map by `bank.countryId` silently drops every non-anchor
 * member.
 */
export function buildPrimeRateByCountry(
  banks: ReadonlyArray<
    Pick<CentralBank, "countryId" | "primeRate" | "monetaryAuthorityId"> & { _id: string }
  >,
  preset?: string
): Map<CountryId, number> {
  const rateByBankId = new Map(banks.map((bank) => [String(bank._id), bank.primeRate]));
  const authorityByBankId = new Map(
    banks.map((bank) => [String(bank._id), bank.monetaryAuthorityId])
  );
  const map = new Map<CountryId, number>();
  for (const countryId of COUNTRY_ORDER) {
    const bankId = getBankId(countryId, preset);
    const rate = rateByBankId.get(authorityByBankId.get(bankId) ?? bankId);
    if (typeof rate === "number" && Number.isFinite(rate)) map.set(countryId, rate);
  }
  // Defensive: keep any doc whose countryId is not covered by COUNTRY_ORDER
  // (e.g. era-specific entities) resolvable under its own countryId.
  for (const bank of banks) {
    if (
      bank.countryId &&
      !map.has(bank.countryId) &&
      typeof bank.primeRate === "number" &&
      Number.isFinite(bank.primeRate)
    ) {
      map.set(bank.countryId, bank.primeRate);
    }
  }
  return map;
}

export function getConfiguredSharedBankMemberCountries(
  bankId: string,
  intorgId?: string
): CountryId[] {
  return COUNTRY_ORDER.map((id) => COUNTRY_CLIENT_CONFIGS[id])
    .filter((config) => {
      const configBankId = config.centralBank.sharedBankId ?? config.id;
      if (configBankId !== bankId) return false;
      if (intorgId && config.centralBank.centralBankIntorgId !== intorgId) return false;
      return true;
    })
    .map((config) => config.id);
}

export { getRepresentativeCentralBankCountry } from "./intorgRepresentative";

async function getIntorgMemberCountries(db: Db, intorgId: string): Promise<CountryId[]> {
  const builtIn = INTERNATIONAL_ORGANIZATIONS[intorgId as keyof typeof INTERNATIONAL_ORGANIZATIONS];
  const defaults = (builtIn?.foundingMembers ?? []) as CountryId[];
  const docs = await organizationMembershipsCollection(db)
    .find({ organizationId: intorgId })
    .project<{ countryId: CountryId }>({ countryId: 1 })
    .toArray();
  return [...new Set([...defaults, ...docs.map((d) => d.countryId)])].filter(
    (countryId): countryId is CountryId => countryId in COUNTRY_CLIENT_CONFIGS
  );
}

function getDefaultBank(
  countryId: CountryId,
  now: Date,
  startingYear?: number
): Omit<CentralBank, "_id"> {
  const config = COUNTRY_CLIENT_CONFIGS[countryId];
  return {
    countryId,
    chairCharacterId: null,
    chairCharacterName: null,
    chairAppointedAt: null,
    chairAppointedBy: null,
    primeRate: getOpeningPolicyRate(countryId, startingYear, config.centralBank.defaultPrimeRate),
    rateHistory: [],
    chairInfamy: 0,
    chairTermExpiresAtTurn: null,
    nominations: [],
    lobbyingPool: [],
    interestRateHistory: [],
    inflationHistory: [],
    expectedInflationHistory: [],
    gdpGrowthHistory: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function buildCentralBankBootstrapUpdate(
  countryId: CountryId,
  bankId: string,
  intorgId?: string,
  now: Date = new Date(),
  startingYear?: number
) {
  return {
    $setOnInsert: { _id: bankId, ...getDefaultBank(countryId, now, startingYear) },
    ...(intorgId ? { $set: { intorgId } } : {}),
  };
}

export async function getCentralBankScope(
  db: Db,
  countryId: CountryId
): Promise<{
  bankId: string;
  memberCountries: CountryId[];
  intorgId?: string;
  currencyCode?: CurrencyCode;
}> {
  const intorgId = COUNTRY_CLIENT_CONFIGS[countryId]?.centralBank.centralBankIntorgId;
  const bankId = getBankId(countryId);
  if (!intorgId) return { bankId, memberCountries: [countryId] };

  const configuredMembers = getConfiguredSharedBankMemberCountries(bankId, intorgId);
  const configuredMemberSet = new Set(configuredMembers);
  const orgMembers = await getIntorgMemberCountries(db, intorgId);

  // Shared-bank scope must stay inside the countries wired to this bank, even
  // if the wider organization has non-euro members or future joiners.
  const memberCountries = orgMembers.filter((memberCountryId) =>
    configuredMemberSet.has(memberCountryId)
  );

  return {
    bankId,
    memberCountries:
      memberCountries.length > 0
        ? memberCountries
        : configuredMembers.length > 0
          ? configuredMembers
          : [countryId],
    intorgId,
  };
}

/** Monetary policy follows euro settlement; national offices and accounts keep their own bank. */
export async function getMonetaryPolicyScope(
  db: Db,
  countryId: CountryId
): ReturnType<typeof getCentralBankScope> {
  const euroScope = await loadActiveEuroMonetaryScope(db);
  if (
    euroScope &&
    activeEuroPolicyBankId(countryId, {
      euroMonetaryUnion: euroScope.union,
      eurozoneEnabled: !euroScope.union,
      euroAdoptedCountries: euroScope.memberCountries,
    }) === euroScope.authorityId
  ) {
    return {
      bankId: euroScope.authorityId,
      memberCountries: euroScope.union
        ? (Object.keys(COUNTRY_CLIENT_CONFIGS) as CountryId[]).filter(
            (country) =>
              activeEuroPolicyBankId(country, { euroMonetaryUnion: euroScope.union }) ===
              euroScope.authorityId
          )
        : euroScope.memberCountries,
      intorgId: "EU",
      currencyCode: "EUR",
    };
  }
  return getCentralBankScope(db, countryId);
}
