import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { SUBSIDIARY_OWNERSHIP_THRESHOLD_PERCENT } from "./corporateOwnershipConstants";
import { shareholderVotingPower, totalVotingPower } from "./superShares";

export {
  SUBSIDIARY_OWNERSHIP_THRESHOLD_PERCENT,
  HOSTILE_TAKEOVER_OWNERSHIP_THRESHOLD_PERCENT,
  HOSTILE_TAKEOVER_PREMIUM_RATE,
} from "./corporateOwnershipConstants";

type ReservedCorporateHolder = { corporationId: ObjectId; shares: number };

const RESERVED_CORPORATE_POSITIONS = Symbol("reservedCorporatePositions");

type CorporationWithReservedPositions = Corporation & {
  [RESERVED_CORPORATE_POSITIONS]?: readonly ReservedCorporateHolder[];
};

/**
 * Attach open corporate sell-order/listing shares to a loaded corporation
 * snapshot in memory (without mutating `shareholders`) so every control check
 * during a turn sees the same effective voting power as live API commands.
 * Uses an own enumerable symbol so shallow spreads (`{ ...corp }`) preserve it
 * while `JSON.stringify`, `Object.keys`, and BSON serialization ignore it.
 */
export function registerReservedCorporatePositions(
  corporation: Corporation,
  positions: readonly ReservedCorporateHolder[]
): void {
  if (positions.length > 0) {
    (corporation as CorporationWithReservedPositions)[RESERVED_CORPORATE_POSITIONS] = positions;
  }
}

/**
 * Corporate holders ranked by CONTROL (voting power), not raw share count.
 * For single-class corps the two are identical; for dual-class corps the
 * founder's supershare votes dilute everyone else's control %, so an economic
 * majority cannot claim subsidiary status or hostile-takeover rights past the
 * founder's voting majority.
 */
export function corporateOwnershipRows(corporation: Corporation): Array<{
  corporationId: ObjectId;
  pct: number;
  shares: number;
}> {
  const totalVotes = totalVotingPower(corporation);
  if (totalVotes <= 0) return [];
  const reserved = (corporation as CorporationWithReservedPositions)[RESERVED_CORPORATE_POSITIONS];
  if (!reserved?.length) {
    const rows: Array<{ corporationId: ObjectId; pct: number; shares: number }> = [];
    for (const sh of corporation.shareholders ?? []) {
      if (sh.corporationId && sh.shares > 0) {
        rows.push({
          corporationId: sh.corporationId,
          pct: (shareholderVotingPower(corporation, sh) / totalVotes) * 100,
          shares: sh.shares,
        });
      }
    }
    return rows;
  }

  const byHolder = new Map<
    string,
    { corporationId: ObjectId; shares: number; superShares?: number }
  >();
  for (const sh of corporation.shareholders ?? []) {
    if (!sh.corporationId || !(sh.shares > 0)) continue;
    byHolder.set(sh.corporationId.toString(), {
      corporationId: sh.corporationId,
      shares: sh.shares,
      superShares: sh.superShares,
    });
  }
  for (const pos of reserved) {
    if (!(pos.shares > 0)) continue;
    const key = pos.corporationId.toString();
    const existing = byHolder.get(key);
    if (existing) existing.shares += pos.shares;
    else byHolder.set(key, { corporationId: pos.corporationId, shares: pos.shares });
  }
  return [...byHolder.values()].map((sh) => ({
    corporationId: sh.corporationId,
    pct: (shareholderVotingPower(corporation, sh) / totalVotes) * 100,
    shares: sh.shares,
  }));
}

/**
 * If another corporation holds over 50% (largest corporate stake wins ties),
 * returns that controlling corporate parent.
 */
export function getControllingCorporateParent(corporation: Corporation): {
  corporationId: ObjectId;
  ownershipPct: number;
} | null {
  const rows = corporateOwnershipRows(corporation);
  if (rows.length === 0) return null;
  rows.sort((a, b) => {
    if (b.pct !== a.pct) return b.pct - a.pct;
    return a.corporationId.toString().localeCompare(b.corporationId.toString());
  });
  const top = rows[0];
  if (top.pct <= SUBSIDIARY_OWNERSHIP_THRESHOLD_PERCENT) return null;
  return {
    corporationId: top.corporationId,
    ownershipPct: Math.round(top.pct * 100) / 100,
  };
}

/** Acquirer's control % (voting power) — see corporateOwnershipRows. */
export function acquirerOwnershipPercent(
  acquirerCorpId: ObjectId,
  corporation: Corporation
): number {
  const totalVotes = totalVotingPower(corporation);
  if (totalVotes <= 0) return 0;
  const row = corporateOwnershipRows(corporation).find((r) =>
    r.corporationId.equals(acquirerCorpId)
  );
  return row ? row.pct : 0;
}
