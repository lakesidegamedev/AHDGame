/**
 * Shared production bridge for 1.25 corporate governance rules (S#173, S#263, S#57, S#218).
 * Keeps ethics scoring, foreign operating license checks, and LBO underwriting
 * available to API routes and UI panels without adding extra route surfaces.
 */
import {
  computeCorporateEthicsScore,
  rankCorporationsByEthics,
  type EthicsInputs,
  type EthicsScore,
} from "./rules/ethicsRanking";
import {
  isLicenseBlockingEntry,
  evaluateLicenseBreaches,
  computeCompanyBanInfamyDelta,
  type OperatingLicenseState,
} from "./rules/foreignOperatingLicense";
import {
  evaluateLeveragedBuyout,
  type LboUnderwritingInput,
  type LboUnderwritingDecision,
} from "./rules/leveragedBuyout";

export {
  computeCorporateEthicsScore,
  rankCorporationsByEthics,
  isLicenseBlockingEntry,
  evaluateLicenseBreaches,
  computeCompanyBanInfamyDelta,
  evaluateLeveragedBuyout,
};
export type {
  EthicsInputs,
  EthicsScore,
  OperatingLicenseState,
  LboUnderwritingInput,
  LboUnderwritingDecision,
};
