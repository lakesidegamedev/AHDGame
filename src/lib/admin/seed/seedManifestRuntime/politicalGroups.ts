import type { CollectionEntry } from "@/lib/admin/seed/seedManifestTypes";

export const RUNTIME_POLITICAL_GROUPS: CollectionEntry[] = [
  {
    name: "politicalGroups",
    category: "runtime",
    notes: "PACs and interest groups with treasury, action budget, scrutiny, and leadership.",
  },
  {
    name: "politicalGroupContributions",
    category: "runtime",
    notes: "Player and corporate contribution totals behind lobby voting power.",
  },
  {
    name: "politicalGroupMemberships",
    category: "runtime",
    notes: "Player lobby memberships. A player belongs to one political group at a time.",
  },
  {
    name: "politicalGroupLedger",
    category: "runtime",
    notes:
      "Public PAC disclosure ledger for contributions, advertisements, sway payments, and disbursements.",
  },
  {
    name: "politicalGroupHeadVotes",
    category: "runtime",
    notes: "Rolling dollar-weighted member votes for lobby head.",
  },
  {
    name: "politicalCorporationTargets",
    category: "runtime",
    notes: "One recurring lobby target per corporation.",
  },
  {
    name: "politicalGroupRelationships",
    category: "runtime",
    notes: "Lobby relationship scores with legislators they have swayed.",
  },
  {
    name: "billSwayOffers",
    category: "runtime",
    notes: "Disclosed conditional and upfront lobby offers on federal bills.",
  },
];
