import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { ObjectId } from "mongodb";
import { listManifestosForElection } from "@/lib/db/collections/manifestos";
import { getPledgeCatalogEntry } from "@/lib/countries/uk/manifesto/pledgeCatalog";
import {
  brokenPledgeElectionMultiplier,
  buildManifestoMultipliers,
  type GroupLeanWithId,
} from "@/lib/countries/uk/manifesto/manifestoPopularity";
import type { ManifestoDeliveryResult } from "@/lib/db/types/manifesto";
import { runtimeConfig } from "@/lib/config/runtime";
import type { ElectorateUnit } from "@/lib/demographics/electorateUnit";
import type { Election } from "@/lib/db/types/election";
import { manifestoCampaignId } from "@/lib/elections/manifestos/campaignId";
import {
  supportsManifestos,
  usesPublicCampaignManifestos,
} from "@/lib/elections/manifestos/campaigns";

/**
 * Election-time bridge from locked manifestos to the vote engine's
 * `manifestoMultipliers` option.
 * Gated off by default: only produces multipliers when env
 * `UK_MANIFESTO_VOTE_EFFECT=1`; otherwise returns undefined and the engine uses 1.0.
 * The flag keeps the balance-sensitive coefficient off in prod until calibrated.
 * When off, the env check short-circuits BEFORE any DB read, so it is a no-op on
 * the hot vote-tally path.
 */
export function isManifestoVoteEffectEnabled(): boolean {
  return runtimeConfig.ukManifestoVoteEffect();
}

/** The per-unit lean list the multiplier builder needs, from the census electorate units. */
export function deriveGroupLeans(electorate: readonly ElectorateUnit[]): GroupLeanWithId[] {
  return electorate.map((unit) => {
    const id = unit.id;
    if (!Number.isFinite(unit.economicLean) || !Number.isFinite(unit.socialLean)) {
      throw new Error(`Electorate unit ${id} has no lean`);
    }
    return { id, economicLean: unit.economicLean, socialLean: unit.socialLean };
  });
}

/**
 * Build the `manifestoMultipliers` map for an election, or `undefined` when the
 * feature is off / not applicable / no locked manifestos exist.
 */
export async function resolveElectionManifestoMultipliers(
  db: Db,
  args: {
    countryId: CountryId;
    electionId: ObjectId;
    election?: Pick<Election, "_id" | "electionType" | "endTime" | "endTurn">;
    isGeneralElection: boolean;
    groups: GroupLeanWithId[];
    priorDeliveryByParty?: Record<string, Pick<ManifestoDeliveryResult, "total" | "broken">>;
  }
): Promise<Record<string, Record<string, number>> | undefined> {
  if (!args.isGeneralElection || !supportsManifestos(args.countryId)) return undefined;
  const nationalCampaign = usesPublicCampaignManifestos(args.countryId);
  if (!nationalCampaign && !isManifestoVoteEffectEnabled()) return undefined;
  const campaignId = args.election
    ? manifestoCampaignId(args.countryId, args.election)
    : nationalCampaign
      ? null
      : args.electionId;
  if (!campaignId) return undefined;

  const manifestos = await listManifestosForElection(db, args.countryId, campaignId);
  const pledgesByParty: Record<string, ReturnType<typeof getPledgeCatalogEntry>[]> = {};
  for (const m of manifestos) {
    if (!m.lockedAt) continue; // only locked manifestos count
    const entries = m.pledges
      .map((p) => getPledgeCatalogEntry(p.catalogEntryId))
      .filter((e): e is NonNullable<typeof e> => e?.countryId === args.countryId);
    if (entries.length > 0) pledgesByParty[m.party] = entries;
  }
  const penalties = Object.entries(args.priorDeliveryByParty ?? {})
    .map(([party, delivery]) => [party, brokenPledgeElectionMultiplier(delivery)] as const)
    .filter(([, penalty]) => penalty !== 1);
  if (Object.keys(pledgesByParty).length === 0 && penalties.length === 0) return undefined;

  const multipliers = buildManifestoMultipliers(
    pledgesByParty as Record<string, NonNullable<ReturnType<typeof getPledgeCatalogEntry>>[]>,
    args.groups
  );
  // Filing no new pledges does not erase the broken ones, so the penalty applies
  // whether or not the party has a manifesto this time.
  for (const [party, penalty] of penalties) {
    const byGroup = (multipliers[party] ??= {});
    for (const { id } of args.groups) {
      byGroup[id] = Math.round((byGroup[id] ?? 1) * penalty * 10000) / 10000;
    }
  }
  return multipliers;
}
