import { isSingleOwnerPrivateCorp, type BoardVisibilityCorp } from "./visibility";

export interface CeoPayAuthorityCorp extends BoardVisibilityCorp {
  ceoId?: unknown;
  ceoVacant?: boolean | null;
}

/**
 * Who may set the CEO salary when there is no board to do it.
 *
 * The elected board chair approves pay from the Board tab. A 100%-private
 * single-owner corporation shows no board chrome (see visibility.ts), so it
 * has no chair; its own CEO sets the salary directly. National corporations
 * keep their state-appointed pay path.
 */
export function ceoMaySetOwnSalary(
  corp: CeoPayAuthorityCorp | null | undefined,
  characterId: string | null | undefined
): boolean {
  if (!corp || !characterId) return false;
  if (corp.ceoVacant === true) return false;
  if (!isSingleOwnerPrivateCorp(corp)) return false;
  return corp.ceoId != null && String(corp.ceoId) === String(characterId);
}
