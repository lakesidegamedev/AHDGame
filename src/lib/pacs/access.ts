import { ObjectId, type ClientSession, type Db } from "mongodb";
import { notFound } from "@/lib/api/errors";
import {
  federalBudgetCollection,
  nationalBudgetCountryFilter,
} from "@/lib/db/repositories/federalBudget";
import { politicalGroupsCollection } from "@/lib/db/repositories/politicalGroups";
import type { PoliticalGroup } from "@/lib/db/types/politicalGroup";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";

export function campaignFundsField(forex: boolean): string {
  return forex ? "currencyBalances.campaign" : "funds";
}

export async function loadCountryLawLevers(
  db: Db,
  countryId: string
): Promise<Partial<LawLevers> | undefined> {
  const budget = await federalBudgetCollection(db)
    .findOne(nationalBudgetCountryFilter([countryId]), { projection: { lawLevers: 1 } })
    .catch(() => null);
  return budget?.lawLevers;
}

export function parseObjectId(value: string, label: string): ObjectId {
  if (!ObjectId.isValid(value)) throw notFound(`${label} not found`);
  return new ObjectId(value);
}

export async function findPoliticalGroup(
  db: Db,
  groupId: ObjectId | string,
  session?: ClientSession
): Promise<PoliticalGroup> {
  const group = await politicalGroupsCollection(db).findOne(
    { _id: typeof groupId === "string" ? new ObjectId(groupId) : groupId },
    { session }
  );
  if (!group) throw notFound("Political group not found");
  return group;
}

export function isPoliticalGroupHead(group: PoliticalGroup, characterId: ObjectId): boolean {
  return Boolean(group.headCharacterId && group.headCharacterId.equals(characterId));
}
