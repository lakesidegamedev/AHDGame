import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "mongodb";
import type { Bill } from "@/lib/db/types";
import { billsCollection } from "@/lib/db/repositories/bills";
import { buildNationalBillCountryScopeFilter } from "@/lib/legislature/nationalBillScope";

export const countryBillOpenings = new AsyncLocalStorage<ReadonlyMap<string, readonly Bill[]>>();

export function billDeadlineReached(turnValue: unknown, date: unknown, turn: number, now: Date) {
  return typeof turnValue === "number"
    ? turnValue <= turn
    : turnValue === undefined && date instanceof Date && date.getTime() <= now.getTime();
}

export function hasDueBillWork(bill: Bill, turn: number, now: Date): boolean {
  const { status } = bill;
  if (status === "proposed" || status === "passed_origin") return true;
  if (bill.lifecycleReceipts?.some((receipt) => receipt.turn === turn)) return true;
  return (
    billDeadlineReached(bill.votingEndsOnTurn, bill.votingEndsAt, turn, now) ||
    billDeadlineReached(
      bill.otherChamberVotingEndsOnTurn,
      bill.otherChamberVotingEndsAt,
      turn,
      now
    ) ||
    billDeadlineReached(bill.overrideVotingEndsOnTurn, bill.overrideVotingEndsAt, turn, now) ||
    billDeadlineReached(bill.presidentActionDeadlineOnTurn, bill.presidentActionDeadline, turn, now)
  );
}

export async function loadCountryBillOpenings(
  db: Db,
  countryIds: ReadonlySet<string>,
  turn: number,
  now: Date
): Promise<Map<string, Bill[]>> {
  const opening = new Map<string, Bill[]>();
  if (!countryIds.size) return opening;
  const bills = await billsCollection(db)
    .find(
      {
        $and: [
          {
            $or: [
              { countryId: { $in: [...countryIds] } },
              ...(countryIds.has("UK") ? [buildNationalBillCountryScopeFilter("UK")] : []),
            ],
          },
          {
            $or: [
              {
                status: {
                  $in: [
                    "proposed",
                    "active",
                    "active_other",
                    "active_both",
                    "enrolled",
                    "passed_origin",
                    "veto_override",
                    "cabinet_review",
                    "override_shugiin",
                  ],
                },
              },
              { "lifecycleReceipts.turn": turn },
            ],
          },
        ],
      },
      { projection: { supplyStatement: 0 } }
    )
    .toArray();
  for (const bill of bills) {
    const country = bill.countryId ?? (bill.stateId?.startsWith("uk_") ? "UK" : undefined);
    if (!country || !hasDueBillWork(bill, turn, now)) continue;
    const rows = opening.get(country);
    if (rows) rows.push(bill);
    else opening.set(country, [bill]);
  }
  return opening;
}

export function withCountryBillOpenings<T>(
  opening: ReadonlyMap<string, readonly Bill[]>,
  work: () => Promise<T>
): Promise<T> {
  return countryBillOpenings.run(opening, work);
}
