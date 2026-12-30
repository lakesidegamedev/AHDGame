/**
 * Shared types for the registration / character-creation surface.
 *
 * Lives in src/lib so both API routes and UI components can import it without
 * the UI reaching into route files (which the architecture audit blocks under
 * "app/components importing API route modules").
 */

export type CountryCreationInfo = {
  id: string;
  name: string;
  flagUrl: string;
  desc: string;
  playerCount: number;
  governmentType: string;
  /** Share of the world's active players. Present only where a country limit applies. */
  activeSharePercent?: number;
  /** Closed to new arrivals for now because it holds too large a share of players. */
  fullForNow?: boolean;
};
