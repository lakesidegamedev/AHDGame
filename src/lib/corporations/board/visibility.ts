/**
 * Pure visibility rule for Board of Directors governance chrome (S#513).
 *
 * 100%-private single-owner corporations (including wholly-owned private
 * subsidiaries and single-founder private corporations) have no external
 * shareholders to elect directors or vote on board agendas, so board UI
 * chrome is omitted. Public corporations and multi-shareholder private
 * corporations keep full Board of Directors governance.
 */

export interface BoardVisibilityCorp {
  isPrivate?: boolean | null;
  countryOwnerId?: unknown;
  publicFloat?: number | null;
  shareholders?: ReadonlyArray<{ shares?: number | null }> | null;
}

export function shouldShowBoardOfDirectors(corp: BoardVisibilityCorp | null | undefined): boolean {
  if (!corp) return false;
  if (corp.countryOwnerId) return false;
  if (!corp.isPrivate) return true;

  const publicFloat =
    typeof corp.publicFloat === "number" && corp.publicFloat > 0 ? corp.publicFloat : 0;
  if (publicFloat > 0) return true;

  const activeHolders = (corp.shareholders ?? []).filter(
    (holder) => typeof holder.shares === "number" && holder.shares > 0
  ).length;
  return activeHolders > 1;
}
