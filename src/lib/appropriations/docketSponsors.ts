import type { Db } from "mongodb";
import type { Character } from "@/lib/db/types";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resolveNationalBudgetProfile, usesNationalOmnibus } from "./rules/countryBudgetProfile";
import { resolveNationalOmnibusAuthority, type NationalOmnibusAuthority } from "./delegation";
import { getSubNationalLegislatureKey, type CountryId } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { resolvePartyNppProposalAccess } from "@/lib/legislature/queries/partyNppProposalAccess";
import type { SupplySponsor } from "./docketView";
import type { SupplyState } from "./rules";

export async function docketSponsors(
  db: Db,
  countryId: CountryId,
  stateId: string | undefined,
  character: Character | null | undefined,
  preset?: string,
  isAdmin?: boolean
): Promise<SupplySponsor[]> {
  const resolved = await docketSponsorsAndAuthority(
    db,
    countryId,
    stateId,
    character,
    preset,
    isAdmin
  );
  return resolved.sponsors;
}

export async function docketSponsorsAndAuthority(
  db: Db,
  countryId: CountryId,
  stateId: string | undefined,
  character: Character | null | undefined,
  preset?: string,
  isAdmin?: boolean
): Promise<{ sponsors: SupplySponsor[]; omnibusAuthority?: NationalOmnibusAuthority }> {
  if (usesNationalOmnibus({ countryId, stateId })) {
    const [{ config }, budget] = await Promise.all([
      loadRuntimeCountryOffices(db, countryId, preset),
      federalBudgetCollection<{
        _id: string;
        legislativeSupply?: SupplyState;
      }>(db).findOne(
        { _id: getNationalBudgetId(countryId) },
        { projection: { legislativeSupply: 1 } }
      ),
    ]);
    const profile = resolveNationalBudgetProfile(countryId, config);
    const omnibusAuthority = await resolveNationalOmnibusAuthority(
      db,
      countryId,
      character,
      budget?.legislativeSupply,
      preset
    );
    const lowerChamber = config.legislature.lowerChamber;
    if (lowerChamber.elected === false || lowerChamber.seats < 1) {
      return { sponsors: [], omnibusAuthority };
    }
    const chamberNote = `starts in the ${profile.originChamberShortName}`;
    const sponsors: SupplySponsor[] = omnibusAuthority.canDraft
      ? [
          {
            chamber: profile.originChamberKey,
            label: omnibusAuthority.isExecutive
              ? `${profile.executiveTitle} (${chamberNote})`
              : `${profile.executiveTitle} delegate (${chamberNote})`,
            viaParty: false,
          },
        ]
      : isAdmin
        ? [
            {
              chamber: profile.originChamberKey,
              label: `Admin override (${chamberNote})`,
              viaParty: false,
              adminOverride: true,
            },
          ]
        : [];
    return { sponsors, omnibusAuthority };
  }
  if (!character) return { sponsors: [] };
  if (stateId) {
    const officeType = getSubNationalLegislatureKey(countryId);
    if (!officeType) return { sponsors: [] };
    const [seat, party] = await Promise.all([
      electedOfficialsCollection(db).findOne(
        { countryId, state: stateId, officeType, characterId: character._id },
        { projection: { _id: 1 } }
      ),
      resolvePartyNppProposalAccess(db, countryId, stateId, character),
    ]);
    return {
      sponsors: [
        ...(seat ? [{ chamber: officeType, label: "My regional seat", viaParty: false }] : []),
        ...(party.npp
          ? [
              {
                chamber: officeType,
                label: "Party legislator",
                viaParty: true,
                usesStateStrength: party.stateChair,
              },
            ]
          : []),
      ],
    };
  }
  return { sponsors: [] };
}
