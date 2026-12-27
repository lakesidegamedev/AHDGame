import type { Db } from "mongodb";
import type { PacContributionLawProvision } from "@/lib/db/types/legislation";
import { afterCommit } from "@/lib/db/sessionDb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { createSystemNewsPost } from "@/lib/news";
import {
  describePacContributionLawProvision,
  resolvePacContributionLaw,
  type PacContributionLawOverride,
  type PacContributionLawSettings,
} from "./rules/contributionLaws";

/**
 * Load the effective PAC contribution law for a country from `gameState`,
 * falling back to country/global defaults when nothing has been legislated.
 */
export async function loadCountryPacContributionLaw(
  db: Db,
  countryId: string
): Promise<PacContributionLawSettings> {
  const gameState = await gameStateCollection(db)
    .findOne({ _id: "current" }, { projection: { pacContributionLawsByCountry: 1 } })
    .catch(() => null);
  return resolvePacContributionLaw(countryId, gameState?.pacContributionLawsByCountry);
}

/**
 * Enact a `pac_contribution_law` bill provision for a country.
 * Updates only the fields specified by the provision so partial reforms leave
 * untouched rules intact.
 */
export async function applyPacContributionLawProvision(
  db: Db,
  provision: PacContributionLawProvision,
  countryId: string
): Promise<PacContributionLawSettings> {
  const cc = countryId.toUpperCase();
  const current = await loadCountryPacContributionLaw(db, cc);
  const nextPatch: PacContributionLawOverride = {
    minContributionAnchor: provision.minContributionAnchor ?? current.minContributionAnchor,
    maxContributionAnchor: provision.maxContributionAnchor ?? current.maxContributionAnchor,
    perCycleContributionCapAnchor:
      provision.perCycleContributionCapAnchor !== undefined
        ? provision.perCycleContributionCapAnchor
        : current.perCycleContributionCapAnchor,
    allowPersonalPacContributions:
      provision.allowPersonalPacContributions ?? current.allowPersonalPacContributions,
    allowCampaignFundPacContributions:
      provision.allowCampaignFundPacContributions ?? current.allowCampaignFundPacContributions,
    allowCorporatePacContributions:
      provision.allowCorporatePacContributions ?? current.allowCorporatePacContributions,
    coolingOffTurns:
      provision.coolingOffTurns !== undefined ? provision.coolingOffTurns : current.coolingOffTurns,
  };
  const resolved = resolvePacContributionLaw(cc, { [cc]: nextPatch });

  await gameStateCollection(db).updateOne(
    { _id: "current" },
    { $set: { [`pacContributionLawsByCountry.${cc}`]: resolved } },
    { upsert: true }
  );

  const countryName = COUNTRY_CONFIGS[cc as CountryId]?.name ?? cc;
  const summary = describePacContributionLawProvision(provision);
  await afterCommit(db, () =>
    createSystemNewsPost(
      `${countryName} enacted campaign finance reform for political groups: ${summary}.`,
      "legislation"
    )
  ).catch(() => {});

  return resolved;
}
