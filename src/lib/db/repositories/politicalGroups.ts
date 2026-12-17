import type { Collection, Document } from "mongodb";
import type {
  BillSwayOffer,
  PoliticalCorporationTarget,
  PoliticalGroup,
  PoliticalGroupContribution,
  PoliticalGroupHeadVote,
  PoliticalGroupLedgerEntry,
  PoliticalGroupMembership,
  PoliticalGroupRelationship,
} from "../types/politicalGroup";
import type { CollectionSource } from "./source";

export function politicalGroupsCollection<TSchema extends Document = PoliticalGroup>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("politicalGroups");
}

export function politicalGroupContributionsCollection<
  TSchema extends Document = PoliticalGroupContribution,
>(db: CollectionSource): Collection<TSchema> {
  return db.collection<TSchema>("politicalGroupContributions");
}

export function politicalGroupMembershipsCollection<
  TSchema extends Document = PoliticalGroupMembership,
>(db: CollectionSource): Collection<TSchema> {
  return db.collection<TSchema>("politicalGroupMemberships");
}

export function politicalGroupLedgerCollection<
  TSchema extends Document = PoliticalGroupLedgerEntry,
>(db: CollectionSource): Collection<TSchema> {
  return db.collection<TSchema>("politicalGroupLedger");
}

export function politicalGroupHeadVotesCollection<
  TSchema extends Document = PoliticalGroupHeadVote,
>(db: CollectionSource): Collection<TSchema> {
  return db.collection<TSchema>("politicalGroupHeadVotes");
}

export function politicalCorporationTargetsCollection<
  TSchema extends Document = PoliticalCorporationTarget,
>(db: CollectionSource): Collection<TSchema> {
  return db.collection<TSchema>("politicalCorporationTargets");
}

export function politicalGroupRelationshipsCollection<
  TSchema extends Document = PoliticalGroupRelationship,
>(db: CollectionSource): Collection<TSchema> {
  return db.collection<TSchema>("politicalGroupRelationships");
}

export function billSwayOffersCollection<TSchema extends Document = BillSwayOffer>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("billSwayOffers");
}
