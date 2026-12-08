import type { Db } from "mongodb";
import type { Character } from "@/lib/db/types";
import { usesUSAppropriations } from "./rules/usAppropriations";
import { getSubNationalLegislatureKey, type CountryId } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { resolveNationalPartyNppAccess } from "@/lib/legislature/queries/nationalPartyNppAccess";
import { resolvePartyNppProposalAccess } from "@/lib/legislature/queries/partyNppProposalAccess";
import type { SupplySponsor } from "./docketView";

export async function docketSponsors(
  db: Db,
  countryId: CountryId,
  stateId: string | undefined,
  character: Character | null | undefined,
  preset?: string
): Promise<SupplySponsor[]> {
  if (!character) return [];
  if (stateId) {
    const officeType = getSubNationalLegislatureKey(countryId);
    if (!officeType) return [];
    const [seat, party] = await Promise.all([
      electedOfficialsCollection(db).findOne(
        { countryId, state: stateId, officeType, characterId: character._id },
        { projection: { _id: 1 } }
      ),
      resolvePartyNppProposalAccess(db, countryId, stateId, character),
    ]);
    return [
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
    ];
  }
  const { config } = await loadRuntimeCountryOffices(db, countryId, preset);
  const { lowerChamber, upperChamber, bicameral } = config.legislature;
  if (lowerChamber.elected === false || lowerChamber.seats < 1) return [];
  const chambers = (bicameral && upperChamber ? [lowerChamber, upperChamber] : [lowerChamber]).map(
    (chamber) => ({
      chamber: chamber.key,
      label: chamber.name,
      officeType: getOfficeTypeForChamber(countryId, chamber.key, preset, config),
    })
  );
  const [seats, party] = await Promise.all([
    electedOfficialsCollection(db)
      .find(
        {
          ...officialsCountryScope(countryId),
          characterId: character._id,
          officeType: { $in: chambers.map((chamber) => chamber.officeType) },
        },
        { projection: { officeType: 1 } }
      )
      .toArray(),
    resolveNationalPartyNppAccess(
      db,
      countryId,
      character,
      chambers,
      undefined,
      usesUSAppropriations({ countryId }) ? "federal-docket" : undefined
    ),
  ]);
  return [
    ...chambers
      .filter((chamber) => seats.some((seat) => seat.officeType === chamber.officeType))
      .map((chamber) => ({ chamber: chamber.chamber, label: chamber.label, viaParty: false })),
    ...(party.sponsor
      ? [{ chamber: party.sponsor.chamber, label: "Party legislator", viaParty: true }]
      : []),
  ];
}
