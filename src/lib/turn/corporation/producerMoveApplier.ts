import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import {
  applyMoneyMove,
  resumeMoneyMove,
  type MoneyMove,
  type MoneyMoveLeg,
} from "@/lib/banking/moneyMove";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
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
  ledgerBatch?: LedgerEntry[];
  tolerateRejected?: boolean;
  onApplied?: (move: MoneyMove) => void;
  statePublicBatchWorldEpoch?: string;
  householdBankBatchWorldEpoch?: string;
  conservedSpendingPowerBatchWorldEpoch?: string;
  floatPayoutBatchWorldEpoch?: string;
}

export function producerMoveApplier(db: Db, turn: number) {
  const apply = async (moves: MoneyMove[], options: ProducerMoveOptions = {}) => {
    const batching = sharedCashBatching(options);
    if (batching && moves.length > 1 && db.client && !boundSession(db)) {
      const groups = groupSharedCashMoves(moves, batching);
      if (groups.some((group) => group.length > 1) && (await assertTransactionSupportAtBoot())) {
        const { prefix, epoch, tracksMembers } = batching;
        const journalPrefix = `${prefix}:${epoch}:${turn}:`;
        const settleGroup = async (rows: SharedCashMove[]): Promise<void> => {
          if (rows.length === 1) {
            await apply([rows[0].move], {
              tolerateRejected: options.tolerateRejected,
              onApplied: options.onApplied,
              ledgerBatch: options.ledgerBatch,
            });
            return;
          }
          const memberKeys = rows.map(({ move }) => move.key);
          const batch =
            new Set(memberKeys).size === rows.length && buildSharedCashBatch(rows, epoch, turn);
          if (batch) {
            const digest = createHash("sha256")
              .update(memberKeys.join("\n"))
              .digest("hex")
              .slice(0, 16);
            const batchKey = `${journalPrefix}batch:${digest}`;
            try {
              await withSessionDb(db, async (transactionDb) => {
                if (tracksMembers) {
                  const existing = await bankMoneyMovesCollection<{ _id: string }>(
                    transactionDb
                  ).findOne(
                    {
                      $or: [
                        { _id: { $in: [batchKey, ...memberKeys] } },
                        {
                          _id: { $gte: journalPrefix, $lt: journalPrefix + "\uFFFF" },
                          producerBatchMoveKeys: { $in: memberKeys },
                        },
                      ],
                    },
                    { projection: { _id: 1 } }
                  );
                  if (existing)
                    throw new Error(
                      `Producer cash batch member already claimed by ${existing._id}`
                    );
                }
                await producerMoveApplier(
                  transactionDb,
                  turn
                )([
                  {
                    ...batch,
                    key: batchKey,
                    record: {
                      ...batch.record,
                      ...(tracksMembers ? { producerBatchMoveKeys: memberKeys } : {}),
                    },
                  },
                ]);
              });
              for (const { move } of rows) options.onApplied?.(move);
              return;
            } catch (error) {
              // An uncertain commit must be recovered from its journal.
              if (!(error instanceof ProducerMoveDeliveryError)) throw error;
            }
          }
          const midpoint = Math.floor(rows.length / 2);
          await settleGroup(rows.slice(0, midpoint));
          await settleGroup(rows.slice(midpoint));
        };
        const lanes = moveLanes(groups, (group) => group.flatMap(({ move }) => move.legs));
        if (!tracksMembers && lanes.length > 1) {
          const batchWaves: SharedCashMove[][][] = [];
          let currentWave: SharedCashMove[][] = [];
          let currentCount = 0;
          for (const lane of lanes) {
            if (currentCount > 0 && currentCount + lane.length > 12) {
              batchWaves.push(currentWave);
              currentWave = [];
              currentCount = 0;
            }
            for (const group of lane) {
              currentWave.push(group);
              currentCount++;
            }
          }
          if (currentWave.length) batchWaves.push(currentWave);
          const settleWave = async (wave: SharedCashMove[][]) => {
            if (wave.length === 1) {
              await settleGroup(wave[0]);
              return;
            }
            const preparedUnits: { moves: MoneyMove[]; notify: MoneyMove[] }[] = [];
            let allPrepared = true;
            for (const rows of wave) {
              if (rows.length === 1) {
                preparedUnits.push({ moves: [rows[0].move], notify: [] });
                continue;
              }
              const memberKeys = rows.map(({ move }) => move.key);
              const batch =
                new Set(memberKeys).size === rows.length && buildSharedCashBatch(rows, epoch, turn);
              if (!batch) {
                allPrepared = false;
                break;
              }
              const digest = createHash("sha256")
                .update(memberKeys.join("\n"))
                .digest("hex")
                .slice(0, 16);
              preparedUnits.push({
                moves: [{ ...batch, key: `${journalPrefix}batch:${digest}` }],
                notify: rows.map(({ move }) => move),
              });
            }
            if (!allPrepared) {
              for (const group of wave) await settleGroup(group);
              return;
            }
            try {
              const appliedSingles = await withSessionDb(db, async (transactionDb) => {
                // A transaction retry must discard both its ledger and its notifications.
                const singles: MoneyMove[] = [];
                const ledgerBatch: LedgerEntry[] = [];
                const applyTx = producerMoveApplier(transactionDb, turn);
                for (const unit of preparedUnits) {
                  if (unit.notify.length === 0) {
                    await applyTx(unit.moves, {
                      ledgerBatch,
                      tolerateRejected: options.tolerateRejected,
                      onApplied: (move) => singles.push(move),
                    });
                  } else {
                    await applyTx(unit.moves, { ledgerBatch });
                  }
                }
                await insertProducerMoveLedger(transactionDb, ledgerBatch);
                return singles;
              });
              for (const move of appliedSingles) options.onApplied?.(move);
              for (const unit of preparedUnits)
                for (const move of unit.notify) options.onApplied?.(move);
              return;
            } catch (error) {
              if (!(error instanceof ProducerMoveDeliveryError)) throw error;
            }
            for (const group of wave) await settleGroup(group);
          };
          await runInLanes(batchWaves, 6, settleWave);
          return;
        }
        await runInLanes(lanes, 10, async (lane) => {
          for (const group of lane) await settleGroup(group);
        });
        return;
      }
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
      const householdBankMove =
        move.kind === "producer_household_bank_deposit" ||
        move.kind === "producer_household_bank_withdrawal";
      let result = householdBankMove
        ? await applyMoneyMove(db, move, { reuseCashPreflight: true })
        : await applyMoneyMove(db, move);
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

    if (moves.length > 1 && !boundSession(db)) {
      await runInLanes(
        moveLanes(moves, (move) => move.legs),
        12,
        async (lane) => {
          for (const move of lane) await applyOne(move);
        }
      );
    } else {
      for (const move of moves) await applyOne(move);
    }
    if (options.ledgerBatch) options.ledgerBatch.push(...entries);
    else await insertProducerMoveLedger(db, entries);
  };
  type ApplyProducerMoves = typeof apply;
  return Object.assign(apply, {
    async withLedgerBatch<T>(work: (run: ApplyProducerMoves) => Promise<T>): Promise<T> {
      const ledgerBatch: LedgerEntry[] = [];
      try {
        const run: ApplyProducerMoves = (moves, options) =>
          apply(moves, { ...options, ledgerBatch });
        return await work(run);
      } finally {
        await insertProducerMoveLedger(db, ledgerBatch);
      }
    },
  });
}

async function insertProducerMoveLedger(db: Db, entries: LedgerEntry[]) {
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
}

interface SharedCashBatching {
  epoch: string;
  prefix: string;
  collections: readonly string[];
  tracksMembers: boolean;
}

function sharedCashBatching(options: ProducerMoveOptions): SharedCashBatching | undefined {
  if (options.householdBankBatchWorldEpoch)
    return {
      epoch: options.householdBankBatchWorldEpoch,
      prefix: "producer-hh-bank",
      collections: ["centralBanks"],
      tracksMembers: false,
    };
  if (options.conservedSpendingPowerBatchWorldEpoch)
    return {
      epoch: options.conservedSpendingPowerBatchWorldEpoch,
      prefix: "producer-hh-spending-power-transfer",
      collections: ["centralBanks"],
      tracksMembers: true,
    };
  if (options.floatPayoutBatchWorldEpoch)
    return {
      epoch: options.floatPayoutBatchWorldEpoch,
      prefix: "producer-float-household",
      collections: ["equityMarketPools", "bondMarketPools"],
      tracksMembers: true,
    };
}

type SharedCashMove = { move: MoneyMove; shared?: MoneyMoveLeg };

function groupSharedCashMoves(moves: MoneyMove[], batching: SharedCashBatching) {
  const groups = new Map<string, SharedCashMove[]>();
  for (const [index, move] of moves.entries()) {
    const candidates = move.legs.filter((leg) =>
      batching.collections.includes(leg.collection ?? "")
    );
    const [leg] = candidates;
    const id = leg?.filter?._id;
    const path = leg?.path;
    const guard = path ? (leg.filter?.[path] as { $gte?: number } | undefined) : undefined;
    const coalescible =
      candidates.length === 1 &&
      typeof id === "string" &&
      path &&
      leg.amount > 0 &&
      !leg.set &&
      !move.record &&
      move.quoteIdentity === undefined &&
      (leg.kind === "credit"
        ? Object.keys(leg.filter!).length === 1
        : leg.kind === "debit" &&
          Object.keys(leg.filter!).length === 2 &&
          guard?.$gte === leg.amount &&
          Object.keys(guard).length === 1);
    const key = coalescible
      ? JSON.stringify([
          leg.collection,
          id,
          path,
          move.kind,
          leg.kind,
          leg.valuation?.currencyCode,
          leg.valuation?.localPerAnchor,
        ])
      : String(index);
    const group = groups.get(key) ?? [];
    group.push({ move, shared: leg });
    groups.set(key, group);
  }
  return [...groups.values()].map((group) =>
    group.sort((a, b) => a.move.key.localeCompare(b.move.key))
  );
}

function buildSharedCashBatch(rows: SharedCashMove[], epoch: string, turn: number) {
  const first = rows[0].shared!;
  const targets = new Set([cashTarget(first)]);
  const inc: Record<string, number> = {};
  let amount = 0;
  const merged: MoneyMove[] = [];
  for (const { move, shared } of rows) {
    amount += shared!.amount;
    for (const [path, delta] of Object.entries(shared!.inc ?? {})) {
      inc[path] = (inc[path] ?? 0) + delta;
    }
    const legs = move.legs.filter((leg) => leg !== shared);
    for (const leg of legs) {
      if (!leg.collection) continue;
      const target = cashTarget(leg);
      if (targets.has(target)) return;
      targets.add(target);
    }
    merged.push({ ...move, legs });
  }
  merged[0].legs.push({
    ...first,
    amount,
    filter: {
      _id: first.filter!._id,
      ...(first.kind === "debit" ? { [first.path!]: { $gte: amount } } : {}),
    },
    ...(Object.keys(inc).length ? { inc } : {}),
  });
  return batchProducerMoves(epoch, turn, merged)[0];
}

function cashTarget(leg: MoneyMoveLeg): string {
  const id = leg.filter?._id;
  return `${leg.collection}:${id !== undefined ? String(id) : JSON.stringify(leg.filter ?? {})}`;
}

/** Keep writes to the same target in one lane even when their funding pools differ. */
function moveLanes<T>(items: readonly T[], legsOf: (item: T) => MoneyMoveLeg[]): T[][] {
  const parent = items.map((_, index) => index);
  const findRoot = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const ownerByTarget = new Map<string, number>();
  for (const [index, item] of items.entries()) {
    for (const leg of legsOf(item)) {
      if (!leg.collection) continue;
      const key = cashTarget(leg);
      const owner = ownerByTarget.get(key);
      if (owner === undefined) ownerByTarget.set(key, index);
      else parent[findRoot(index)] = findRoot(owner);
    }
  }
  const lanes = new Map<number, T[]>();
  for (const [index, item] of items.entries()) {
    const root = findRoot(index);
    const lane = lanes.get(root) ?? [];
    lane.push(item);
    lanes.set(root, lane);
  }
  return [...lanes.values()];
}
