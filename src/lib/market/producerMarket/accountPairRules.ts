/** Direct counterparty restrictions, keyed by the account that set them. */
export type BlockedAccountPairs = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * A restriction set by either company blocks a new trade in either direction.
 * Internal deliveries and deliveries under an already signed agreement continue.
 */
export function accountPairMayTrade(
  blocked: BlockedAccountPairs,
  buyer: string,
  seller: string,
  signedAgreement = false
): boolean {
  return (
    buyer === seller ||
    signedAgreement ||
    (!blocked.get(buyer)?.has(seller) && !blocked.get(seller)?.has(buyer))
  );
}
