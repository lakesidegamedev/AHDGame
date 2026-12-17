import { isCeoActor, type CeoActor } from "@/lib/corporations/ceoActor";
import type { Corporation, CorporateOfficerRole } from "@/lib/db/types/corporation";

export const CORPORATE_OFFICER_ROLES = ["finance", "operations"] as const;

function hasSeatedPlayerCeo(corp: Corporation): boolean {
  const tenure = corp.ceoHistory?.at(-1);
  return Boolean(
    corp.ceoId &&
    corp.userId &&
    !corp.ceoVacant &&
    !corp.countryOwnerId &&
    !corp.isNationalized &&
    corp.ownershipState !== "stateOwned" &&
    (!corp.ceoType || corp.ceoType === "character") &&
    (!tenure || (tenure.endTurn === undefined && String(tenure.holderId) === String(corp.ceoId)))
  );
}

export function canAppointCorporateOfficers(corp: Corporation, actor: CeoActor): boolean {
  return hasSeatedPlayerCeo(corp) && isCeoActor(corp, actor);
}

export function activeCorporateOfficer(corp: Corporation, role: CorporateOfficerRole) {
  const officer = corp.corporateOfficers?.[role];
  if (!officer || !hasSeatedPlayerCeo(corp)) return null;
  if (
    String(officer.appointedByCeoId) !== String(corp.ceoId) ||
    officer.ceoTenureCount !== (corp.ceoHistory?.length ?? 0)
  )
    return null;
  return officer;
}

export function isCorporateOfficer(corp: Corporation, actor: CeoActor, role: CorporateOfficerRole) {
  const officer = activeCorporateOfficer(corp, role);
  return (
    officer !== null &&
    String(officer.userId) === actor.userId &&
    String(officer.characterId) === String(actor.character?._id ?? actor.activeCharacterId ?? "")
  );
}
