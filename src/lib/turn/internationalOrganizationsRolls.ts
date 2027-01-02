/**
 * Who may vote on an international organization's ballots this turn.
 * Members are read once per turn and refreshed only for organizations whose
 * membership changed, and a suspended member is left off every roll it would vote on.
 */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CountryTierSnapshot } from "@/lib/country/countryTier";
import { getAllCountryAccess } from "@/lib/countryAccess";
import { getOrganizationMembershipsCollection } from "@/lib/db/collections";
import type { OrgMemberId } from "@/lib/db/types/internationalOrganization";
import { backgroundMembersOf } from "@/lib/internationalOrganizations/backgroundOrgVoting";
import { nppGovernedMembers } from "@/lib/internationalOrganizations/ballotRoll";
import {
  playerVotingMembers,
  suspendedMembers,
} from "@/lib/internationalOrganizations/orgMembership";
import {
  ballotIsPlayerOnly,
  type OrgBallotKind,
} from "@/lib/internationalOrganizations/resolutionRules";
import { backgroundVotesOn } from "@/lib/internationalOrganizations/rules/backgroundOrgVote";
import { getMembers } from "@/lib/internationalOrganizations/service";

type MembershipRow = { organizationId: string; countryId: OrgMemberId };
export type MembershipSnapshot = {
  rows: MembershipRow[];
  byOrg: Map<string, OrgMemberId[]>;
  dirtyOrgs: Set<string>;
  hasRows: boolean;
  dirty: boolean;
};

export async function loadMembershipsSnapshot(db: Db): Promise<MembershipSnapshot> {
  const col = await getOrganizationMembershipsCollection(db);
  const rows = (await col
    .find({}, { projection: { _id: 0, countryId: 1, organizationId: 1 } })
    .toArray()) as MembershipRow[];
  const byOrg = new Map<string, OrgMemberId[]>();
  for (const row of rows) {
    const list = byOrg.get(row.organizationId) ?? [];
    list.push(row.countryId);
    byOrg.set(row.organizationId, list);
  }
  return { rows, byOrg, dirtyOrgs: new Set(), hasRows: rows.length > 0, dirty: false };
}

export async function getMembersCached(
  db: Db,
  organizationId: string,
  memberships?: MembershipSnapshot
): Promise<OrgMemberId[]> {
  if (!memberships?.hasRows) return getMembers(db, organizationId);
  if (memberships.byOrg.has(organizationId)) return memberships.byOrg.get(organizationId)!;
  if (!memberships.dirtyOrgs.has(organizationId)) return [];
  const members = await getMembers(db, organizationId);
  memberships.byOrg.set(organizationId, members);
  memberships.dirtyOrgs.delete(organizationId);
  return members;
}

export function invalidateMembershipsOrg(
  memberships: MembershipSnapshot | undefined,
  orgId: string
) {
  if (!memberships) return;
  memberships.dirty = true;
  memberships.dirtyOrgs.add(orgId);
  memberships.byOrg.delete(orgId);
}

export type AccessTable = Awaited<ReturnType<typeof getAllCountryAccess>>;

export async function ballotVotingMembers(
  db: Db,
  organizationId: string,
  kind: OrgBallotKind,
  tiers?: CountryTierSnapshot,
  memberships?: MembershipSnapshot,
  access?: AccessTable,
  beforeGovernmentReads?: Promise<void>
): Promise<CountryId[]> {
  const [members, table, suspended] = await Promise.all([
    getMembersCached(db, organizationId, memberships),
    access ? Promise.resolve(access) : getAllCountryAccess(db),
    suspendedMembers(db, organizationId),
  ]);
  const players = playerVotingMembers(members, table).filter((id) => !suspended.has(id));
  if (ballotIsPlayerOnly(kind)) return players;
  const canVote = (id: CountryId) => !suspended.has(id);
  const legislating = (
    await legislatingMembers(
      db,
      organizationId,
      players,
      memberships,
      table,
      members,
      beforeGovernmentReads
    )
  ).filter(canVote);
  const background =
    !tiers || tiers.backgroundIds.length === 0 || !backgroundVotesOn(kind)
      ? []
      : backgroundMembersOf(members, tiers).filter(canVote);
  // A suspended party stays on a trade agreement's roll: it cannot vote, so the
  // agreement fails, rather than binding a country that never agreed to it.
  const silenced = kind === "free_trade_agreement" ? [...suspended] : [];
  return Array.from(new Set([...legislating, ...background, ...(silenced as CountryId[])]));
}

export async function legislatingMembers(
  db: Db,
  organizationId: string,
  players?: CountryId[],
  memberships?: MembershipSnapshot,
  access?: AccessTable,
  preloadedMembers?: OrgMemberId[],
  beforeGovernmentReads?: Promise<void>
): Promise<CountryId[]> {
  const loadMembers = () =>
    preloadedMembers
      ? Promise.resolve(preloadedMembers)
      : getMembersCached(db, organizationId, memberships);
  const [enabled, governed] = await Promise.all([
    players
      ? Promise.resolve(players)
      : Promise.all([
          loadMembers(),
          access ? Promise.resolve(access) : getAllCountryAccess(db),
          suspendedMembers(db, organizationId),
        ]).then(([m, t, suspended]) =>
          playerVotingMembers(m, t).filter((id) => !suspended.has(id))
        ),
    nppGovernedMembers(db, loadMembers, beforeGovernmentReads),
  ]);
  return Array.from(new Set([...enabled, ...governed]));
}
