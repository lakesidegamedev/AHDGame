/**
 * Re-exports the shared FiscalBase loader from src/lib so scripts and admin
 * API routes share one implementation.
 */

export {
  loadCountryFiscalBases as loadSeedFiscalBases,
  type LoadedCountryFiscalBase,
} from "@/lib/econometrics/seedBases";
