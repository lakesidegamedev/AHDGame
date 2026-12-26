import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import {
  isInOrganizationEarlyWindow,
  organizationEarlyNationalCapRefusal,
} from "@/lib/parties/rules/organizationOpening";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nationalPartyElectionsCollection } from "@/lib/db/repositories/nationalPartyElections";
import { orgRegLedgerCollection } from "@/lib/db/repositories/orgRegLedger";

/**
 * Check the early-iteration national org-building fairness guardrail (turns
 * 49–72). Returns a player-facing refusal message when blocked, or `undefined`
 * when allowed. Makes zero database queries outside the early window or for
 * state-pool builds.
 */
export async function checkEarlyNationalOrgCap(
  db: Db,
  input: {
    countryId: CountryId;
    partyId: string;
    scope: "state" | "national-targeted";
    currentTurn: number | undefined;
  }
): Promise<string | undefined> {
  if (input.scope !== "national-targeted" || !isInOrganizationEarlyWindow(input.currentTurn)) {
    return undefined;
  }

  const unseatedDefaults = await politicalPartiesCollection(db)
    .find(
      { countryId: input.countryId, isDefault: true, chairId: null },
      { projection: { sequentialId: 1 } }
    )
    .toArray();
  const unseatedIds = unseatedDefaults.map((p) => String(p.sequentialId));

  let pendingDefaultChairElection = false;
  if (unseatedIds.length > 0) {
    const openChairElection = await nationalPartyElectionsCollection(db).countDocuments(
      {
        countryId: input.countryId,
        partyId: { $in: unseatedIds },
        role: "chair",
        status: "voting",
      },
      { limit: 1 }
    );
    pendingDefaultChairElection = openChairElection > 0;
  }

  const buildsThisTurn = pendingDefaultChairElection
    ? 0
    : await orgRegLedgerCollection(db).countDocuments({
        turn: input.currentTurn,
        countryId: input.countryId,
        partyId: input.partyId,
        metric: "org",
        source: "action",
        note: { $in: ["action:build-org:national", "action:build-org"] },
      });

  return organizationEarlyNationalCapRefusal({
    currentTurn: input.currentTurn,
    scope: input.scope,
    pendingDefaultChairElection,
    nationalBuildsThisTurn: buildsThisTurn,
  });
}
