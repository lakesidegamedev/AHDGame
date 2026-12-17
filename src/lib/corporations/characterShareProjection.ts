/**
 * Return character positions in shareholder order. Keep the parent company
 * even if it has no character positions, so callers still check exemptions
 * and value each currency. Share quantities are checked by the caller.
 */
export const characterShareProjection = {
  $map: {
    input: { $filter: { input: "$shareholders", as: "holder", cond: "$$holder.characterId" } },
    as: "holder",
    in: { characterId: "$$holder.characterId", shares: "$$holder.shares" },
  },
} as const;
