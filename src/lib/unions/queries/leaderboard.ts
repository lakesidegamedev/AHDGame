import type { Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporations";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP, getSeedCurrencyCode } from "@/lib/constants/currencies";
import { loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { unionApproval, unionMembers } from "@/lib/unions/unionDues";
import { UNION_FOUNDING_ACTION_COST, unionFoundingCostLocal } from "@/lib/unions/unionFounding";
import { genericUnionName } from "@/lib/unions/unionNames";
import { resolveUnionOwners } from "@/lib/unions/unionOwnerDisplay";

export interface UnionLeaderboardRow {
  unionId: string;
  name: string;
  logoUrl: string | null;
  countryId: CountryId;
  countryName: string;
  sectorType: string;
  sectorLabel: string;
  leaderName: string | null;
  leader: {
    id: string;
    name: string;
    sequentialId: number | null;
    avatarUrl: string | null;
    borderKey: string | null;
    tintColor: string | null;
    isNPP: boolean;
  } | null;
  isVacant: boolean;
  members: number;
  approval: number;
  treasury: number;
  demandedWageLevel: number | null;
  suspended: boolean;
  currency: string;
}

export interface UnionsLeaderboardPayload {
  unions: UnionLeaderboardRow[];
  bannedCountries: Array<{ countryId: string; countryName: string }>;
  availableCountries: Array<{ countryId: string; countryName: string }>;
  founding: { actionCost: number; costLocal: number };
}

export async function loadUnionsLeaderboard(
  db: Db,
  rawCountryParam: string | null
): Promise<UnionsLeaderboardPayload> {
  const countryParam = rawCountryParam ? rawCountryParam.toUpperCase() : null;
  const countryFilter =
    countryParam && countryParam in COUNTRY_CONFIGS ? { countryId: countryParam as CountryId } : {};

  const [availableCountryIds, bannedBudgets, unions, forexEnabled, preset] = await Promise.all([
    unionsCollection(db).distinct("countryId"),
    federalBudgetCollection(db)
      .find({ unionsBanned: true }, { projection: { countryId: 1 } })
      .toArray(),
    unionsCollection(db)
      .find(countryFilter, {
        projection: {
          _id: 1,
          name: 1,
          logoUrl: 1,
          countryId: 1,
          sectorType: 1,
          ownerId: 1,
          ownerType: 1,
          approval: 1,
          treasury: 1,
          demandedWageLevel: 1,
          suspended: 1,
        },
      })
      .toArray(),
    isForexEnabled(),
    getGameStatePresetOrDefault(db),
  ]);

  const availableCountries = availableCountryIds
    .map((cid) => ({ countryId: cid, countryName: COUNTRY_CONFIGS[cid]?.name ?? cid }))
    .sort((a, b) => a.countryName.localeCompare(b.countryName));
  const bannedCountryIds = new Set(
    bannedBudgets.map((b) => b.countryId).filter((c): c is NonNullable<typeof c> => !!c)
  );
  const bannedCountries = [...bannedCountryIds].map((countryId) => ({
    countryId,
    countryName: COUNTRY_CONFIGS[countryId as keyof typeof COUNTRY_CONFIGS]?.name ?? countryId,
  }));

  const [ownersById, memberSectors] = await Promise.all([
    resolveUnionOwners(db, unions, { includeAvatar: true }),
    unions.length
      ? corporateSectorsCollection(db)
          .find(
            { representingUnionId: { $in: unions.map((u) => u._id) } },
            { projection: { representingUnionId: 1, workers: 1, unionization: 1 } }
          )
          .toArray()
      : Promise.resolve([]),
  ]);

  const sectorsByUnionId = new Map<string, CorporateSector[]>();
  for (const sector of memberSectors) {
    if (!sector.representingUnionId) continue;
    const key = sector.representingUnionId.toString();
    const group = sectorsByUnionId.get(key) ?? [];
    group.push(sector);
    sectorsByUnionId.set(key, group);
  }

  const rows: UnionLeaderboardRow[] = unions
    .map((u) => {
      const members = unionMembers(sectorsByUnionId.get(u._id.toString()) ?? []);
      const owner = u.ownerId ? ownersById.get(u.ownerId.toString()) : undefined;
      return {
        unionId: u._id.toString(),
        name: u.name ?? genericUnionName(u.countryId, u.sectorType),
        logoUrl: u.logoUrl ?? null,
        countryId: u.countryId,
        countryName: COUNTRY_CONFIGS[u.countryId]?.name ?? u.countryId,
        sectorType: u.sectorType,
        sectorLabel: OPERATING_SECTOR_TYPE_LABELS[u.sectorType] ?? u.sectorType,
        leaderName: owner?.name ?? (u.ownerId ? "Unknown" : null),
        leader: owner
          ? {
              id: owner.id,
              name: owner.name,
              sequentialId: owner.sequentialId,
              avatarUrl: owner.avatarUrl,
              borderKey: owner.borderKey,
              tintColor: owner.tintColor,
              isNPP: owner.isNPP,
            }
          : null,
        isVacant: u.ownerId == null,
        members,
        approval: unionApproval(u),
        treasury: u.treasury,
        demandedWageLevel: u.demandedWageLevel,
        // Budget ban flag is authoritative even for unions seeded after enactment.
        suspended: u.suspended === true || bannedCountryIds.has(u.countryId),
        currency:
          preset !== undefined
            ? getSeedCurrencyCode(u.countryId, preset)
            : (COUNTRY_CURRENCY_MAP[u.countryId] ?? "USD"),
      };
    })
    .sort(
      (a, b) => b.members - a.members || b.treasury - a.treasury || a.name.localeCompare(b.name)
    );

  const campaignRates = forexEnabled ? await loadCampaignCurrencyRates(db) : undefined;
  const founding = {
    actionCost: UNION_FOUNDING_ACTION_COST,
    costLocal: unionFoundingCostLocal({
      preset,
      countryId:
        countryParam && countryParam in COUNTRY_CONFIGS
          ? (countryParam as CountryId)
          : COUNTRY_CONFIGS.US.id,
      forexEnabled,
      campaignRates,
    }),
  };

  return { unions: rows, bannedCountries, availableCountries, founding };
}
