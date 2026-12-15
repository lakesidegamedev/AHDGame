import type { Db, Document, ObjectId } from "mongodb";
import { apiAbuseScansCollection } from "@/lib/db/repositories/apiAbuseScans";
import { apiAccessLogCollection } from "@/lib/db/repositories/apiAccessLog";

export interface AccessRow {
  path: string;
  method: string;
  ip: string;
  userId?: string | null;
  keyId?: string | null;
  timestamp: Date;
}

export type AbuseSignal =
  | { type: "high_volume"; requestCount: number; threshold: number }
  | {
      type: "fixed_interval_polling";
      samples: number;
      intervalMs: number;
      coefficientOfVariation: number;
    }
  | { type: "id_enumeration"; template: string; distinctIds: number; threshold: number };

export interface AbuseFinding {
  /** The actor the requests were attributed to. */
  actor: string;
  actorType: "user" | "key" | "ip";
  requestCount: number;
  windowMs: number;
  signals: AbuseSignal[];
}

export const ABUSE_THRESHOLDS = {
  /** Total requests by one actor in the window. */
  highVolume: 600,
  /** Minimum samples before we trust a polling-cadence verdict. */
  pollingMinSamples: 20,
  /** Inter-arrival coefficient of variation at/under which cadence looks scripted. */
  pollingMaxCv: 0.1,
  /** Distinct ids hit under one endpoint template before it reads as enumeration. */
  enumerationMinDistinctIds: 30,
  /** Default look-back window. */
  windowMs: 60 * 60 * 1000,
} as const;

/** Prefer the most specific identity available: account > key > IP. */
export function actorOf(row: AccessRow): { actor: string; actorType: AbuseFinding["actorType"] } {
  if (row.userId) return { actor: row.userId, actorType: "user" };
  if (row.keyId) return { actor: row.keyId, actorType: "key" };
  return { actor: row.ip || "unknown", actorType: "ip" };
}

const DIGITS = "0123456789";
const HEX_DIGITS = DIGITS + "abcdefABCDEF";

function isIdSegment(seg: string): boolean {
  const alphabet = seg.length === 24 ? HEX_DIGITS : DIGITS;
  return seg.length > 0 && [...seg].every((char) => alphabet.includes(char));
}

/** Collapse numeric / ObjectId path segments to `:id` so we can group by endpoint shape. */
export function templatizePath(path: string): string {
  return path
    .split("/")
    .map((seg) => (isIdSegment(seg) ? ":id" : seg))
    .join("/");
}

/** Fixed-interval polling: many requests spaced at a near-constant cadence. */
export function detectPolling(
  timestamps: number[],
  minSamples: number = ABUSE_THRESHOLDS.pollingMinSamples,
  maxCv: number = ABUSE_THRESHOLDS.pollingMaxCv
): Extract<AbuseSignal, { type: "fixed_interval_polling" }> | null {
  if (timestamps.length < minSamples) return null;
  const sorted = [...timestamps].sort((a, b) => a - b);
  const deltas: number[] = [];
  for (let i = 1; i < sorted.length; i++) deltas.push(sorted[i] - sorted[i - 1]);

  const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
  const variance = deltas.reduce((a, d) => a + (d - mean) ** 2, 0) / deltas.length;
  return pollingSignal(timestamps.length, mean, variance, maxCv);
}

function pollingSignal(
  samples: number,
  mean: number,
  variance: number,
  maxCv: number
): Extract<AbuseSignal, { type: "fixed_interval_polling" }> | null {
  if (mean <= 0) return null;
  const cv = Math.sqrt(variance) / mean;
  if (cv > maxCv) return null;
  return {
    type: "fixed_interval_polling",
    samples,
    intervalMs: Math.round(mean),
    coefficientOfVariation: Number(cv.toFixed(3)),
  };
}

/** Sequential-id enumeration: many distinct ids hit under one endpoint template. */
export function detectEnumeration(
  rows: AccessRow[],
  minDistinct: number = ABUSE_THRESHOLDS.enumerationMinDistinctIds
): Extract<AbuseSignal, { type: "id_enumeration" }>[] {
  const byTemplate = new Map<string, Set<string>>();
  for (const row of rows) {
    const template = templatizePath(row.path);
    if (!template.includes(":id")) continue;
    let set = byTemplate.get(template);
    if (!set) {
      set = new Set();
      byTemplate.set(template, set);
    }
    set.add(row.path);
  }

  const signals: Extract<AbuseSignal, { type: "id_enumeration" }>[] = [];
  for (const [template, ids] of byTemplate) {
    if (ids.size >= minDistinct) {
      signals.push({
        type: "id_enumeration",
        template,
        distinctIds: ids.size,
        threshold: minDistinct,
      });
    }
  }
  return signals;
}

interface DetectOptions {
  windowMs?: number;
  highVolume?: number;
  pollingMinSamples?: number;
  pollingMaxCv?: number;
  enumerationMinDistinctIds?: number;
}

/** Run every signal against a single actor's rows. Returns null if nothing fires. */
export function analyzeActor(rows: AccessRow[], opts: DetectOptions = {}): AbuseFinding | null {
  if (rows.length === 0) return null;
  const { actor, actorType } = actorOf(rows[0]);
  const signals: AbuseSignal[] = [];

  const highVolume = opts.highVolume ?? ABUSE_THRESHOLDS.highVolume;
  if (rows.length >= highVolume) {
    signals.push({ type: "high_volume", requestCount: rows.length, threshold: highVolume });
  }

  const polling = detectPolling(
    rows.map((r) => r.timestamp.getTime()),
    opts.pollingMinSamples,
    opts.pollingMaxCv
  );
  if (polling) signals.push(polling);

  signals.push(...detectEnumeration(rows, opts.enumerationMinDistinctIds));

  if (signals.length === 0) return null;
  return {
    actor,
    actorType,
    requestCount: rows.length,
    windowMs: opts.windowMs ?? ABUSE_THRESHOLDS.windowMs,
    signals,
  };
}

/** Group in-memory rows by actor and analyze each. */
export function detectAbuse(rows: AccessRow[], opts: DetectOptions = {}): AbuseFinding[] {
  const byActor = new Map<string, AccessRow[]>();
  for (const row of rows) {
    const { actor, actorType } = actorOf(row);
    const key = `${actorType}:${actor}`;
    const group = byActor.get(key);
    if (group) group.push(row);
    else byActor.set(key, [row]);
  }

  const findings: AbuseFinding[] = [];
  for (const group of byActor.values()) {
    const finding = analyzeActor(group, opts);
    if (finding) findings.push(finding);
  }
  // Most active actors first.
  return findings.sort((a, b) => b.requestCount - a.requestCount);
}

interface ScanEvent {
  _id: ObjectId;
  identity: Pick<AbuseFinding, "actor" | "actorType">;
  timestamp: Date;
  firstAt: Date;
  lastAt: Date;
  requestCount: number;
  event: { template: string; path: string } | { template?: undefined };
}

const SCAN_BATCH_SIZE = 256;

function scanPipeline(since: Date): Document[] {
  return [
    { $match: { timestamp: { $gte: since } } },
    {
      $project: {
        timestamp: 1,
        path: { $toString: { $ifNull: ["$path", ""] } },
        identity: {
          $switch: {
            branches: [
              {
                case: { $and: ["$userId", { $ne: ["$userId", ""] }] },
                then: { actor: { $toString: "$userId" }, actorType: "user" },
              },
              {
                case: { $and: ["$keyId", { $ne: ["$keyId", ""] }] },
                then: { actor: { $toString: "$keyId" }, actorType: "key" },
              },
            ],
            default: {
              actor: {
                $cond: [{ $eq: [{ $ifNull: ["$ip", ""] }, ""] }, "unknown", { $toString: "$ip" }],
              },
              actorType: "ip",
            },
          },
        },
      },
    },
    {
      $setWindowFields: {
        partitionBy: "$identity",
        output: {
          firstAt: { $min: "$timestamp" },
          lastAt: { $max: "$timestamp" },
          requestCount: { $count: {} },
        },
      },
    },
    {
      $set: {
        template: {
          $reduce: {
            input: { $split: ["$path", "/"] },
            initialValue: null,
            in: {
              $concat: [
                { $cond: [{ $eq: ["$$value", null] }, "", { $concat: ["$$value", "/"] }] },
                {
                  $cond: [
                    {
                      $and: [
                        { $ne: ["$$this", ""] },
                        {
                          $eq: [
                            {
                              $trim: {
                                input: "$$this",
                                chars: {
                                  $cond: [
                                    { $eq: [{ $strLenCP: "$$this" }, 24] },
                                    HEX_DIGITS,
                                    DIGITS,
                                  ],
                                },
                              },
                            },
                            "",
                          ],
                        },
                      ],
                    },
                    ":id",
                    "$$this",
                  ],
                },
              ],
            },
          },
        },
      },
    },
    {
      // A time-ordered pass per actor gives cadence. A path-ordered pass
      // makes duplicates adjacent even when one actor hits many distinct paths.
      $project: {
        identity: 1,
        timestamp: 1,
        firstAt: 1,
        lastAt: 1,
        requestCount: 1,
        event: {
          $cond: [
            { $gte: [{ $indexOfCP: ["$template", ":id"] }, 0] },
            [{}, { template: "$template", path: "$path" }],
            [{}],
          ],
        },
      },
    },
    { $unwind: "$event" },
    {
      $sort: {
        "identity.actorType": 1,
        "identity.actor": 1,
        "event.template": 1,
        "event.path": 1,
        timestamp: 1,
        _id: 1,
      },
    },
  ];
}

interface FirstRequest {
  time: number;
  id: string;
}

function byFirstRequest(a: FirstRequest, b: FirstRequest): number {
  return a.time - b.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Stream request and distinct-path events with Mongo's disk-backed sort. */
export async function scanApiAbuse(
  db: Db,
  opts: DetectOptions = {}
): Promise<{ windowMs: number; scannedRows: number; findings: AbuseFinding[] }> {
  const {
    highVolume = ABUSE_THRESHOLDS.highVolume,
    pollingMinSamples = ABUSE_THRESHOLDS.pollingMinSamples,
    pollingMaxCv = ABUSE_THRESHOLDS.pollingMaxCv,
    enumerationMinDistinctIds = ABUSE_THRESHOLDS.enumerationMinDistinctIds,
    windowMs = ABUSE_THRESHOLDS.windowMs,
  } = opts;
  const since = new Date(Date.now() - windowMs);
  const cursor = apiAccessLogCollection(db).aggregate<ScanEvent>(scanPipeline(since), {
    allowDiskUse: true,
    batchSize: SCAN_BATCH_SIZE,
    collation: { locale: "simple" },
  });

  const findings: { first: FirstRequest; finding: AbuseFinding }[] = [];
  let scannedRows = 0;
  let actor: (typeof findings)[number] | undefined;
  let meanInterval = 0;
  let squaredDeviation = 0;
  let previousTime: number | undefined;
  let template: string | undefined;
  let previousPath: string | undefined;
  let distinctIds = 0;
  let templateFirst: FirstRequest | undefined;
  let enumeration: { first: FirstRequest; signal: AbuseSignal }[] = [];

  function finishTemplate() {
    if (template !== undefined && templateFirst && distinctIds >= enumerationMinDistinctIds) {
      enumeration.push({
        first: templateFirst,
        signal: {
          type: "id_enumeration",
          template,
          distinctIds,
          threshold: enumerationMinDistinctIds,
        },
      });
    }
  }

  function finishActor() {
    if (!actor) return;
    finishTemplate();
    const { requestCount, signals } = actor.finding;
    if (!(requestCount < pollingMinSamples)) {
      const polling = pollingSignal(
        requestCount,
        meanInterval,
        squaredDeviation / (requestCount - 1),
        pollingMaxCv
      );
      if (polling) signals.push(polling);
    }
    enumeration.sort((a, b) => byFirstRequest(a.first, b.first));
    for (const { signal } of enumeration) signals.push(signal);
    if (signals.length > 0) findings.push(actor);
  }

  for await (const row of cursor) {
    const time = row.timestamp.getTime();
    const { identity, requestCount } = row;
    if (
      !actor ||
      actor.finding.actor !== identity.actor ||
      actor.finding.actorType !== identity.actorType
    ) {
      finishActor();
      actor = {
        first: { time, id: row._id.toHexString() },
        finding: { ...identity, requestCount, windowMs, signals: [] },
      };
      if (requestCount >= highVolume) {
        actor.finding.signals.push({ type: "high_volume", requestCount, threshold: highVolume });
      }
      meanInterval = (row.lastAt.getTime() - row.firstAt.getTime()) / (requestCount - 1);
      squaredDeviation = 0;
      previousTime = undefined;
      template = undefined;
      enumeration = [];
    }

    if (row.event.template === undefined) {
      scannedRows++;
      if (previousTime !== undefined) squaredDeviation += (time - previousTime - meanInterval) ** 2;
      previousTime = time;
    } else {
      if (row.event.template !== template) {
        finishTemplate();
        template = row.event.template;
        previousPath = undefined;
        distinctIds = 0;
        templateFirst = undefined;
      }
      if (row.event.path !== previousPath) {
        previousPath = row.event.path;
        distinctIds++;
        const first = { time, id: row._id.toHexString() };
        if (!templateFirst || byFirstRequest(first, templateFirst) < 0) templateFirst = first;
      }
    }
  }
  finishActor();

  findings.sort(
    (a, b) => b.finding.requestCount - a.finding.requestCount || byFirstRequest(a.first, b.first)
  );
  return { windowMs, scannedRows, findings: findings.map(({ finding }) => finding) };
}

export interface ApiAbuseScan {
  detectedAt: Date;
  windowMs: number;
  scannedRows: number;
  flaggedActors: number;
  findings: AbuseFinding[];
}

/** Run a scan and persist the result to `apiAbuseScans` (TTL-bounded). */
export async function persistApiAbuseScan(db: Db, opts: DetectOptions = {}): Promise<ApiAbuseScan> {
  const result = await scanApiAbuse(db, opts);
  const scan: ApiAbuseScan = {
    detectedAt: new Date(),
    windowMs: result.windowMs,
    scannedRows: result.scannedRows,
    flaggedActors: result.findings.length,
    findings: result.findings,
  };
  await apiAbuseScansCollection<Document>(db).insertOne(scan);
  return scan;
}

/** Most recent persisted scan, or null if none has run yet. */
export async function getLatestApiAbuseScan(db: Db): Promise<ApiAbuseScan | null> {
  const doc = await apiAbuseScansCollection<Document>(db)
    .find({})
    .sort({ detectedAt: -1 })
    .limit(1)
    .next();
  if (!doc) return null;
  return {
    detectedAt: doc.detectedAt instanceof Date ? doc.detectedAt : new Date(doc.detectedAt),
    windowMs: Number(doc.windowMs ?? 0),
    scannedRows: Number(doc.scannedRows ?? 0),
    flaggedActors: Number(doc.flaggedActors ?? 0),
    findings: Array.isArray(doc.findings) ? (doc.findings as AbuseFinding[]) : [],
  };
}
