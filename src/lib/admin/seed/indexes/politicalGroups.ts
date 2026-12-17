import type { IndexPlan } from "@/lib/migrations/indexPlans";

export const POLITICAL_GROUP_INDEXES: readonly IndexPlan[] = [
  // PACs and interest groups: one source key per group, contributor totals, and public ledger.
  {
    collection: "politicalGroups",
    keys: { sourceKey: 1 },
    options: { name: "politicalGroups_sourceKey", unique: true },
  },
  {
    collection: "politicalGroups",
    keys: { countryId: 1, kind: 1 },
    options: { name: "politicalGroups_countryId_kind" },
  },
  {
    collection: "politicalGroupContributions",
    keys: { groupId: 1, contributorKind: 1, contributorId: 1 },
    options: { name: "politicalGroupContributions_group_contributor", unique: true },
  },
  {
    collection: "politicalGroupContributions",
    keys: { groupId: 1, totalContributed: -1 },
    options: { name: "politicalGroupContributions_group_total" },
  },
  {
    collection: "politicalGroupContributions",
    keys: { contributorKind: 1, contributorId: 1 },
    options: { name: "politicalGroupContributions_contributor" },
  },
  {
    collection: "politicalGroupMemberships",
    keys: { characterId: 1 },
    options: { name: "politicalGroupMemberships_characterId", unique: true },
  },
  {
    collection: "politicalGroupMemberships",
    keys: { groupId: 1, joinedAt: 1 },
    options: { name: "politicalGroupMemberships_group_joinedAt" },
  },
  {
    collection: "politicalGroupLedger",
    keys: { groupId: 1, createdAt: -1 },
    options: { name: "politicalGroupLedger_group_createdAt" },
  },
  {
    collection: "politicalGroupLedger",
    keys: { groupId: 1, turn: 1 },
    options: { name: "politicalGroupLedger_group_turn" },
  },
  {
    collection: "politicalGroupLedger",
    keys: { idempotencyKey: 1 },
    options: { name: "politicalGroupLedger_idempotencyKey", unique: true, sparse: true },
  },
  {
    collection: "politicalGroupLedger",
    keys: { billId: 1 },
    options: { name: "politicalGroupLedger_billId", sparse: true },
  },
  {
    collection: "politicalGroupLedger",
    keys: { electionId: 1 },
    options: { name: "politicalGroupLedger_electionId", sparse: true },
  },
  {
    collection: "politicalGroupHeadVotes",
    keys: { groupId: 1, voterKind: 1, voterId: 1 },
    options: { name: "politicalGroupHeadVotes_group_voter", unique: true },
  },
  {
    collection: "politicalGroupHeadVotes",
    keys: { groupId: 1, candidateCharacterId: 1 },
    options: { name: "politicalGroupHeadVotes_group_candidate" },
  },
  {
    collection: "politicalCorporationTargets",
    keys: { corporationId: 1 },
    options: { name: "politicalCorporationTargets_corporationId", unique: true },
  },
  {
    collection: "politicalCorporationTargets",
    keys: { groupId: 1 },
    options: { name: "politicalCorporationTargets_groupId" },
  },
  {
    collection: "politicalGroupRelationships",
    keys: { groupId: 1, targetKind: 1, targetId: 1 },
    options: { name: "politicalGroupRelationships_group_target", unique: true },
  },
  {
    collection: "billSwayOffers",
    keys: { billId: 1, status: 1 },
    options: { name: "billSwayOffers_bill_status" },
  },
  {
    collection: "billSwayOffers",
    keys: { groupId: 1, createdAt: -1 },
    options: { name: "billSwayOffers_group_createdAt" },
  },
  {
    collection: "billSwayOffers",
    keys: { idempotencyKey: 1 },
    options: { name: "billSwayOffers_idempotencyKey", unique: true, sparse: true },
  },
  {
    collection: "billSwayOffers",
    keys: { targetKind: 1, targetId: 1, status: 1 },
    options: { name: "billSwayOffers_target_status" },
  },
];
