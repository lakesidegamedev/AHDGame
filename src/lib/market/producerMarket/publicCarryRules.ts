/** The key of one public budget line: good, book and, when it has one, state. */
export function carryLineKey(commodity: string, book: string, stateId?: string): string {
  return stateId ? `${commodity}|${book}|${stateId}` : `${commodity}|${book}`;
}

/** The id publicOrders gives a public buyer's order for one line. */
export function publicOrderId(
  accountId: string,
  commodity: string,
  book: string,
  stateId?: string
): string {
  return stateId
    ? `public:${accountId}:${commodity}:${book}:${stateId}`
    : `public:${accountId}:${commodity}:${book}`;
}
