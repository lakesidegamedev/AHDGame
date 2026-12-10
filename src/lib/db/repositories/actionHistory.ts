import type { AggregateOptions, Db, Document, MongoClient, ObjectId } from "mongodb";
import type { ActionLog } from "@/lib/db/types/gameState";
import { actionLogsCollection } from "./actionLogs";
import { actionLogArchivesCollection } from "./actionLogArchives";

/** Match shared identity before unpacking events, then match the original row shape. */
export function actionHistoryStages(filter: Document): Document[] {
  const partFilter: Document = {};
  for (const field of ["characterId", "userId", "countryId"]) {
    if (filter[field] !== undefined) partFilter[field] = filter[field];
  }
  if (filter._id?.$lt) partFilter.firstId = { $lt: filter._id.$lt };
  if (filter._id?.$gte) partFilter.lastId = { $gte: filter._id.$gte };
  if (filter.createdAt?.$gte) partFilter.lastAt = { $gte: filter.createdAt.$gte };
  if (filter.createdAt?.$lte) partFilter.firstAt = { $lte: filter.createdAt.$lte };
  return [
    { $match: filter },
    {
      $unionWith: {
        coll: "actionLogArchives",
        pipeline: [
          { $match: partFilter },
          { $unwind: "$events" },
          {
            $project: {
              _id: "$events._id",
              characterId: 1,
              userId: 1,
              characterName: 1,
              username: 1,
              countryId: 1,
              characterDeletedAt: 1,
              createdAt: "$events.createdAt",
              turn: "$events.turn",
              actionType: "$events.actionType",
              actionCost: "$events.actionCost",
              result: "$events.result",
            },
          },
          { $match: filter },
        ],
      },
    },
  ];
}

const snapshotSupport = new WeakMap<MongoClient, Promise<boolean>>();

export async function actionHistoryReadOptions(db: Db): Promise<AggregateOptions> {
  const client = db.client;
  if (!client) return {};
  let topology = snapshotSupport.get(client);
  if (!topology) {
    topology = client
      .db("admin")
      .command({ hello: 1 })
      .then((hello) => Boolean(hello.setName) || hello.msg === "isdbgrid")
      .catch((error: unknown) => {
        snapshotSupport.delete(client);
        throw error;
      });
    snapshotSupport.set(client, topology);
  }
  return (await topology) ? { readConcern: { level: "snapshot" } } : {};
}

export async function readActionHistory<T extends Document>(
  db: Db,
  filter: Document,
  stages: Document[]
): Promise<T[]> {
  const options = await actionHistoryReadOptions(db);
  return actionLogsCollection(db)
    .aggregate<T>([...actionHistoryStages(filter), ...stages], options)
    .toArray();
}

export async function countActionHistory(
  db: Db,
  filter: Document,
  options?: { limit: number }
): Promise<number> {
  const stages = options ? [{ $limit: options.limit }] : [];
  const [row] = await readActionHistory<{ count: number }>(db, filter, [
    ...stages,
    { $count: "count" },
  ]);
  return row?.count ?? 0;
}

/** Bound the archive scan by the last indexed live result on current pages. */
export async function readActionHistoryPage(db: Db, filter: Document, limit: number) {
  const anchors = await actionLogsCollection(db)
    .find(filter, { projection: { _id: 1 } })
    .sort({ _id: -1 })
    .limit(limit)
    .toArray();
  const minimum = anchors.length === limit ? anchors.at(-1)?._id : undefined;
  const stages = [{ $sort: { _id: -1 } }, { $limit: limit }];
  if (minimum) {
    const results = await readActionHistory<ActionLog>(
      db,
      { ...filter, _id: { ...filter._id, $gte: minimum } },
      stages
    );
    if (results.length === limit) return results;
  }
  return readActionHistory<ActionLog>(db, filter, stages);
}

/** Raw rows go first so work in flight cannot leave an archive key after removal. */
export async function eraseActionHistory(db: Db, filter: { characterId?: ObjectId }) {
  const logs = await actionLogsCollection(db).deleteMany(filter);
  await actionLogArchivesCollection(db).deleteMany(filter);
  return logs;
}

export async function stampActionHistoryDeleted(
  db: Db,
  characterId: ObjectId,
  stamp: { characterDeletedAt: Date; characterName: string; username: string; countryId?: string }
) {
  await actionLogsCollection<Document>(db).updateMany({ characterId }, { $set: stamp });
  await actionLogArchivesCollection(db).updateMany({ characterId }, { $set: stamp });
}
