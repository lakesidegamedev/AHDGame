import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import { applyMoneyMove, resumeMoneyMove, type MoneyMove } from "@/lib/banking/moneyMove";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { assertTransactionSupportAtBoot } from "@/lib/db/transactionSupport";
import type { LedgerEntry } from "@/lib/ledger/types";
import {
  batchProducerMoves,
  producerMoveLedgerLegs,
} from "@/lib/market/producerMarket/liveFundingRules";
import { householdOpeningAlreadyApplied, reconcileAppliedFunding } from "./fundingRetryReconcile";
import { runInLanes } from "../settlementLanes";

class ProducerMoveDeliveryError extends Error {}

interface ProducerMoveOptions {
  tolerateRejected?: boolean;
  onApplied?: (move: MoneyMove) => void;
  statePublicBatchWorldEpoch?: string;
  householdBankBatchWorldEpoch?: string;
}

export function producerMoveApplier(db: Db, turn: number) {
  const apply = async (moves: MoneyMove[], options: ProducerMoveOptions = {}) => {
    const householdEpoch = options.householdBankBatchWorldEpoch;
    if (
      householdEpoch &&
      moves.length > 1 &&
      db.client &&
      !boundSession(db) &&
      (await assertTransactionSupportAtBoot())
    ) {
      const groups = new Map<string, MoneyMove[]>();
      for (const move of moves) {
        const bankLeg = move.legs.find((leg) => leg.collection === "centralBanks");
        const key = `${move.kind}:${String(bankLeg?.filter?._id)}:${bankLeg?.valuation?.currencyCode}:${bankLeg?.valuation?.localPerAnchor}`;
        const group = groups.get(key) ?? [];
        group.push(move);
        groups.set(key, group);
      }
      const groupsByBank = new Map<string, MoneyMove[][]>();
      for (const group of groups.values()) {
        const bankId = String(
          group[0]!.legs.find((leg) => leg.collection === "centralBanks")!.filter?._id
        );
        const bankGroups = groupsByBank.get(bankId) ?? [];
        bankGroups.push(group);
        groupsByBank.set(bankId, bankGroups);
      }
      await runInLanes([...groupsByBank.values()], 10, async (bankGroups) => {
        for (const group of bankGroups) {
          const ordered = [...group].sort((a, b) => a.key.localeCompare(b.key));
          const settleGroup = async (rows: MoneyMove[]): Promise<void> => {
            if (rows.length === 1) {
              await apply(rows, { ...options, householdBankBatchWorldEpoch: undefined });
              return;
            }
            const bankLeg = rows[0]!.legs.find((leg) => leg.collection === "centralBanks")!;
            const total = rows.reduce(
              (sum, move) =>
                sum + move.legs.find((leg) => leg.collection === "centralBanks")!.amount,
              0
            );
            const mergedBankLeg = {
              ...bankLeg,
              amount: total,
              filter:
                bankLeg.kind === "debit"
                  ? { _id: bankLeg.filter!._id, externalBroadMoney: { $gte: total } }
                  : bankLeg.filter,
            };
            const merged = rows.map((move, index) => ({
              ...move,
              legs: [
                ...move.legs.filter((leg) => leg.collection !== "centralBanks"),
                ...(index === 0 ? [mergedBankLeg] : []),
              ],
            }));
            const [batch] = batchProducerMoves(householdEpoch, turn, merged);
            const digest = createHash("sha256")
              .update(rows.map((move) => move.key).join("\n"))
              .digest("hex")
              .slice(0, 16);
            try {
              await withSessionDb(db, (transactionDb) =>
                producerMoveApplier(
                  transactionDb,
                  turn
                )([
                  {
                    ...batch,
                    key: `producer-hh-bank:${householdEpoch}:${turn}:batch:${digest}`,
                  },
                ])
              );
              for (const move of rows) options.onApplied?.(move);
            } catch (error) {
              if (!(error instanceof ProducerMoveDeliveryError)) throw error;
              const midpoint = Math.floor(rows.length / 2);
              await settleGroup(rows.slice(0, midpoint));
              await settleGroup(rows.slice(midpoint));
            }
          };
          await settleGroup(ordered);
        }
      });
      return;
    }
    const epoch = options.statePublicBatchWorldEpoch;
    const funding = moves[0]?.kind === "producer_state_public_funding";
    if (
      epoch &&
      moves.length > 1 &&
      db.client &&
      (!funding || moves.every((move) => move.record?.statePublicFunding)) &&
      (await assertTransactionSupportAtBoot())
    ) {
      const ordered = [...moves].sort(
        (a, b) =>
          (funding ? a.legs[0].collection! : a.legs[1].collection!).localeCompare(
            funding ? b.legs[0].collection! : b.legs[1].collection!
          ) || a.key.localeCompare(b.key)
      );
      const [batch] = batchProducerMoves(epoch, turn, ordered);
      const digest = createHash("sha256")
        .update(ordered.map((move) => move.key).join("\n"))
        .digest("hex")
        .slice(0, 16);
      const flow = funding ? "funding" : "return";
      try {
        await withSessionDb(db, (transactionDb) =>
          producerMoveApplier(
            transactionDb,
            turn
          )([
            {
              ...batch,
              key: `producer-state-public-${flow}:${epoch}:${turn}:batch:${digest}`,
              record: {
                ...batch.record,
                ...(funding
                  ? {
                      statePublicFundingBatch: ordered.map(
                        (move) => move.record!.statePublicFunding
                      ),
                    }
                  : {}),
              },
            },
          ])
        );
        return;
      } catch (error) {
        // Only a known rolled-back delivery can be split. Isolating a refusal
        // keeps the other states in batches and preserves their funding.
        if (!(error instanceof ProducerMoveDeliveryError)) throw error;
        if (funding && ordered.length > 4) {
          const midpoint = Math.floor(ordered.length / 2);
          await apply(ordered.slice(0, midpoint), options);
          await apply(ordered.slice(midpoint), options);
          return;
        }
      }
    }
    const entries: LedgerEntry[] = [];
    const applyOne = async (move: MoneyMove) => {
      let result = await applyMoneyMove(db, move);
      // An existing key may be a move a crash left half done: finish it.
      if (result.status === "replayed") result = await resumeMoneyMove(db, move.key);
      // A Treasury-funded move whose guarded debit found less cash than read
      // moved nothing; the public buyer goes without this turn.
      if (result.status === "rejected" && options.tolerateRejected) return;
      // Reconcile funding batches without minting the same cash twice.
      if (result.status === "rejected") {
        const corrected = await reconcileAppliedFunding(db, move);
        if (corrected) return;
        // The household opening seed lands once per world (its key carries the
        // world epoch). A retry after a later failure in the same turn rebuilds it
        // from that attempt's wage bill, so the amount can differ and the journal
        // refuses the repeat. The seed already landed: it is done, not a failure.
        if (await householdOpeningAlreadyApplied(db, move)) return;
      }
      if (result.status !== "applied" && result.status !== "replayed")
        throw new ProducerMoveDeliveryError(
          `Producer money move ${move.key} ${result.status}${result.error ? `: ${result.error}` : ""}`
        );
      options.onApplied?.(move);
      // Witness the move in the ledger, like the settlement witnesses its own
      // cash; the id derives from the move key, so a replay adds nothing.
      const legs = producerMoveLedgerLegs(move);
      if (legs)
        entries.push({
          _id: new ObjectId(
            createHash("sha256").update(`${move.key}:ledger`).digest("hex").slice(0, 24)
          ),
          turn,
          createdAt: new Date(),
          txType: "producer_market_transfer",
          legs,
          balanced: Math.abs(legs.reduce((sum, leg) => sum + leg.anchorAmount, 0)) < 1e-6,
          emitSite: "producerMarket/fundedProducerTurn",
        });
    };

    // When running outside a bound transaction session with multiple moves,
    // partition moves into connected components sharing any target document
    // (collection + _id) so disjoint countries/wallets run concurrently while
    // moves sharing a central bank, pool, or budget execute strictly in order.
    if (moves.length > 1 && !boundSession(db)) {
      const n = moves.length;
      const parent = Array.from({ length: n }, (_, i) => i);
      const findRoot = (x: number): number => {
        while (parent[x] !== x) {
          parent[x] = parent[parent[x]];
          x = parent[x];
        }
        return x;
      };
      const union = (a: number, b: number) => {
        const ra = findRoot(a);
        const rb = findRoot(b);
        if (ra !== rb) parent[rb] = ra;
      };
      const ownerByTarget = new Map<string, number>();
      for (let i = 0; i < n; i++) {
        for (const leg of moves[i].legs) {
          if (!leg.collection) continue;
          const idVal = leg.filter?._id;
          const key = `${leg.collection}:${idVal !== undefined ? String(idVal) : JSON.stringify(leg.filter ?? {})}`;
          const prev = ownerByTarget.get(key);
          if (prev === undefined) ownerByTarget.set(key, i);
          else union(prev, i);
        }
      }
      const laneMap = new Map<number, MoneyMove[]>();
      for (let i = 0; i < n; i++) {
        const root = findRoot(i);
        let lane = laneMap.get(root);
        if (!lane) {
          lane = [];
          laneMap.set(root, lane);
        }
        lane.push(moves[i]);
      }
      const lanes = [...laneMap.values()];
      const concurrency = Math.min(12, lanes.length);
      let cursor = 0;
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (cursor < lanes.length) {
            const lane = lanes[cursor++];
            for (const move of lane) {
              await applyOne(move);
            }
          }
        })
      );
    } else {
      for (const move of moves) {
        await applyOne(move);
      }
    }
    if (entries.length > 0)
      await ledgerEntriesCollection(db)
        .insertMany(entries, { ordered: false })
        .catch((error: unknown) => {
          // Duplicate ids are replays already witnessed; anything else is real.
          const { code, writeErrors } = error as {
            code?: number;
            writeErrors?: { code?: number }[];
          };
          if (writeErrors ? writeErrors.some((e) => e.code !== 11000) : code !== 11000) throw error;
        });
  };
  return apply;
}
