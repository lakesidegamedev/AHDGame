import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { NppForeignPolicyMode } from "@/lib/db/types/gameState";
import type { Bill } from "@/lib/db/types/legislation";
import type { OrganizationLegislation } from "@/lib/db/types/internationalOrganization";
import { getOrganizationLegislationCollection } from "@/lib/db/collections";
import { getConflictsCollection } from "@/lib/db/collections/conflicts";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import {
  loadOrganizationDefsById,
  recordOrgHistoryEvent,
} from "@/lib/internationalOrganizations/service";
import { buildJoinConflictBill } from "@/lib/internationalOrganizations/commands/buildJoinConflictBill";
import { hasBillLifecycle } from "@/lib/legislature/hasBillLifecycle";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import { isNppAutonomyEnabled } from "@/lib/nppAutonomy/featureFlag";
import { getAllCountryAccess } from "@/lib/countryAccess";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { foreignPolicyModeFrom } from "@/lib/nppAutonomy/foreignPolicyRollout";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import {
  classifyWarEntry,
  assessWarEntryPoliticalPressure,
  enactImmediateWarEntry,
  warEntryIsImmediate,
} from "@/lib/military/warEntryPolicy";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { billsCollection } from "@/lib/db/repositories/bills";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";

type ActiveJoinResolution = OrganizationLegislation & {
  type: "join_conflict";
  status: "active";
};

function billKey(resolutionId: string, countryId: string): string {
  return `${resolutionId}:${countryId}`;
}

/**
 * A join-conflict resolution is a standing request to its current autonomous
 * members, not just those from the enactment turn. This sweep creates the
 * missing national bill once; ratification and military prep remain in the
 * normal country lifecycle. Player governments are skipped: the enactment
 * path already creates their bills.
 */
export async function reconcileAutonomousWarEntryBills(db: Db): Promise<number> {
  const rollout = await gameStateCollection<{
    _id: string;
    nppForeignPolicyMode?: NppForeignPolicyMode;
  }>(db).findOne({ _id: "current" }, { projection: { nppForeignPolicyMode: 1 } });
  const autonomousPolicyActive = foreignPolicyModeFrom(rollout?.nppForeignPolicyMode) === "active";

  const resolutions = (await (
    await getOrganizationLegislationCollection(db)
  )
    .find({ type: "join_conflict", status: "active" })
    .toArray()) as ActiveJoinResolution[];
  if (resolutions.length === 0) return 0;

  const resolutionIds = resolutions.map((resolution) => resolution._id.toString());
  const orgIds = [...new Set(resolutions.map(({ organizationId }) => organizationId))];
  const theaterIds = [
    ...new Set(
      resolutions.flatMap(({ joinConflictTheaterId }) =>
        joinConflictTheaterId ? [joinConflictTheaterId] : []
      )
    ),
  ];
  const [existingBills, conflicts, memberships, definitions, preset, currentTurn] =
    await Promise.all([
      billsCollection(db)
        .find({
          provisions: {
            $elemMatch: { type: "join_conflict", resolutionId: { $in: resolutionIds } },
          },
        } as never)
        .project<Pick<Bill, "_id" | "countryId" | "status" | "provisions">>({
          countryId: 1,
          status: 1,
          provisions: 1,
        })
        .toArray(),
      getConflictsCollection(db)
        .find({ _id: { $in: theaterIds } })
        .toArray(),
      organizationMembershipsCollection(db)
        .find(
          { organizationId: { $in: orgIds } },
          { projection: { countryId: 1, organizationId: 1 } }
        )
        .toArray(),
      loadOrganizationDefsById(db, orgIds),
      loadWorldPreset(db),
      getCurrentTurn(db),
    ]);
  const existing = new Map<
    string,
    Pick<Bill, "_id" | "status"> & {
      provision: Extract<NonNullable<Bill["provisions"]>[number], { type: "join_conflict" }>;
    }
  >();
  for (const bill of existingBills) {
    if (!bill.countryId) continue;
    for (const provision of bill.provisions ?? []) {
      if (provision.type !== "join_conflict") continue;
      existing.set(billKey(provision.resolutionId, bill.countryId), { ...bill, provision });
    }
  }

  const conflictById = new Map(conflicts.map((conflict) => [conflict._id, conflict]));
  const membersByOrg = new Map<string, CountryId[]>();
  for (const { organizationId, countryId } of memberships) {
    if (!(countryId in COUNTRY_CONFIGS)) continue;
    const members = membersByOrg.get(organizationId) ?? [];
    members.push(countryId as CountryId);
    membersByOrg.set(organizationId, members);
  }
  const eligibleCountries = new Set<CountryId>();
  if (autonomousPolicyActive && (await isNppAutonomyEnabled(db))) {
    const access = await getAllCountryAccess(db);
    for (const members of membersByOrg.values()) {
      for (const countryId of members) {
        if (access[countryId]?.enabledForPlayers === false && hasBillLifecycle(countryId))
          eligibleCountries.add(countryId);
      }
    }
  }
  const formations = eligibleCountries.size
    ? await governmentFormationsCollection(db)
        .find(
          { _id: { $in: [...eligibleCountries] }, status: "formed" },
          { projection: { presidentNppId: 1, pmNppId: 1 } }
        )
        .toArray()
    : [];
  const headIdByCountry = new Map(
    formations.map((formation) => [formation._id, formation.presidentNppId ?? formation.pmNppId])
  );
  const headIds = formations.flatMap((formation) => {
    const headId = formation.presidentNppId ?? formation.pmNppId;
    return headId ? [headId] : [];
  });
  const heads = headIds.length
    ? await nppsCollection(db)
        .find({ _id: { $in: headIds } }, { projection: { _id: 1, name: 1, party: 1 } })
        .toArray()
    : [];
  const headById = new Map(heads.map((head) => [head._id.toString(), head]));

  let actions = 0;
  for (const resolution of resolutions) {
    const theaterId = resolution.joinConflictTheaterId;
    const side = resolution.joinConflictSide;
    if (!theaterId || !side) continue;
    const warEntryOrganization = definitions.get(resolution.organizationId);

    const conflict = conflictById.get(theaterId);
    if (!conflict || isConflictConcluded(conflict.status)) continue;
    const chosen = side === "A" ? conflict.sideA.countries : conflict.sideB.countries;
    const opposing = side === "A" ? conflict.sideB.countries : conflict.sideA.countries;
    const members = membersByOrg.get(resolution.organizationId) ?? [];

    for (const countryId of members) {
      const key = billKey(resolution._id.toString(), countryId);
      const bill = existing.get(key);
      if (opposing.includes(countryId)) continue;

      const stake = classifyWarEntry({
        conflict,
        countryId,
        side,
        organizationId: resolution.organizationId,
        organization: warEntryOrganization ?? undefined,
        defendingCountryId: resolution.joinConflictDefendingCountryId,
      });
      if (chosen.includes(countryId)) {
        if (bill && bill.status !== "signed") {
          const now = new Date();
          await billsCollection(db).updateOne(
            { _id: bill._id, status: { $nin: ["signed", "failed", "withdrawn"] } },
            { $set: { status: "signed", enactedAt: now, updatedAt: now } }
          );
        }
        continue;
      }

      if (warEntryIsImmediate(stake)) {
        const result = await enactImmediateWarEntry({
          db,
          conflict,
          countryId,
          side,
          organizationId: resolution.organizationId,
          currentTurn,
          stake,
        });
        const now = new Date();
        if (bill && bill.status !== "signed") {
          await billsCollection(db).updateOne(
            { _id: bill._id, status: { $nin: ["signed", "failed", "withdrawn"] } },
            { $set: { status: "signed", enactedAt: now, updatedAt: now } }
          );
        }
        await recordOrgHistoryEvent(
          db,
          countryId,
          currentTurn,
          stake === "collective_defense"
            ? `${resolution.organizationId} collective defense invoked: entered ${conflict.name} immediately.`
            : `${COUNTRY_CONFIGS[countryId].name} entered ${conflict.name} as a principal belligerent.`,
          { organizationId: resolution.organizationId, legislationId: resolution._id.toString() }
        );
        if (result.joined) actions++;
        continue;
      }

      if (bill && autonomousPolicyActive && !bill.provision.politicalPressure) {
        const politicalPressure = await assessWarEntryPoliticalPressure({
          db,
          countryId,
          organizationId: resolution.organizationId,
          organization: warEntryOrganization ?? undefined,
          stake,
          currentTurn,
        });
        await billsCollection(db).updateOne(
          { _id: bill._id },
          {
            $set: {
              "provisions.$[entry].entryStake": stake,
              "provisions.$[entry].politicalPressure": politicalPressure,
              updatedAt: new Date(),
            },
          },
          {
            arrayFilters: [
              {
                "entry.type": "join_conflict",
                "entry.resolutionId": resolution._id.toString(),
              },
            ],
          }
        );
        bill.provision.entryStake = stake;
        bill.provision.politicalPressure = politicalPressure;
        actions++;
      }

      if (bill) continue;
      const headId = headIdByCountry.get(countryId);
      const head = headId ? headById.get(headId.toString()) : undefined;
      if (!head) continue;

      const billId = await buildJoinConflictBill({
        db,
        countryId,
        preset,
        sponsor: {
          characterId: head._id,
          characterName: head.name,
          party: head.party,
          isNpp: true,
        },
        conflictName: conflict.name,
        organizationId: resolution.organizationId,
        provision: {
          type: "join_conflict",
          theaterId,
          side,
          organizationId: resolution.organizationId,
          resolutionId: resolution._id.toString(),
          entryStake: stake,
          politicalPressure: await assessWarEntryPoliticalPressure({
            db,
            countryId,
            organizationId: resolution.organizationId,
            organization: warEntryOrganization ?? undefined,
            stake,
            currentTurn,
          }),
        },
      });
      existing.set(key, {
        _id: billId,
        status: "active_both",
        provision: {
          type: "join_conflict",
          theaterId,
          side,
          organizationId: resolution.organizationId,
          resolutionId: resolution._id.toString(),
          entryStake: stake,
        },
      });
      actions++;
    }
  }
  return actions;
}
