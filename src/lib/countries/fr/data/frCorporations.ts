/**
 * France sovereign issuer identifiers.
 *
 * The FR sovereign issuer corporation is created by
 * generateCountryOwnedSeedData() in budgets.ts alongside the other market
 * sovereign issuers (`000…0a01` block); the 1953 state holding uses the
 * separate 700…0a1 block. Keeping the ids here matches the BR/RU constant files
 * and lets the uniqueness contract cover France.
 */
export const FR_PUBLIC_CORPORATION_OID = "00000000000000000000a001";
export const FR_PUBLIC_CEO_OID = "00000000000000000000a002";
export const FR_PUBLIC_USER_OID = "00000000000000000000a003";
export const FR_PUBLIC_SEQUENTIAL_ID = 900_019;
