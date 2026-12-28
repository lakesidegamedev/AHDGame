import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getCountryDisplayName } from "@/lib/constants/countryClientConfig";
import { INTERNATIONAL_ORGANIZATIONS } from "@/lib/constants/internationalOrganizations";
import { leavingTheBlocTemplate, losingAnAllyTemplate } from "@/lib/crises/blocBreakTemplates";
import { createCrisisFromTemplate } from "@/lib/crises/createCrisisFromTemplate";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { removeOrganizationMembership } from "@/lib/internationalOrganizations/withdrawalBills";
import { EASTERN_FOUNDATION, EUROPEAN_TREATIES } from "./rules/integrationLadder";

const EASTERN_ORGANIZATIONS = ["WARSAW_PACT", "COMECON"] as const;

/**
 * A country has left Moscow's treaties. It cannot keep the alliance and the
 * trade council built on them, and both capitals must decide what comes next.
 */
export async function breakWithEasternBloc(
  db: Db,
  countryId: CountryId,
  turn: number
): Promise<void> {
  const held = await organizationMembershipsCollection(db)
    .find(
      { countryId, organizationId: { $in: [...EASTERN_ORGANIZATIONS] } },
      { projection: { organizationId: 1 } }
    )
    .toArray();
  for (const id of EASTERN_ORGANIZATIONS) {
    if (!held.some((row) => row.organizationId === id)) continue;
    await removeOrganizationMembership(
      db,
      countryId,
      id,
      INTERNATIONAL_ORGANIZATIONS[id].name,
      turn
    );
  }
  const moscow = EUROPEAN_TREATIES[EASTERN_FOUNDATION].guarantor as CountryId;
  // When Moscow itself walks away the treaties end, and nobody has defied it.
  if (countryId === moscow) return;
  const crises = [
    { country: countryId, template: leavingTheBlocTemplate() },
    {
      country: moscow,
      template: losingAnAllyTemplate(countryId, getCountryDisplayName(countryId)),
    },
  ];
  for (const { country, template } of crises) {
    await createCrisisFromTemplate(db, {
      template,
      scope: "country",
      countryIds: [country],
      regionIds: [],
      // Bills are enacted mid-turn; the crisis phase announces it on the next one.
      currentTurn: turn + 1,
      autoSource: "condition",
    });
  }
}
