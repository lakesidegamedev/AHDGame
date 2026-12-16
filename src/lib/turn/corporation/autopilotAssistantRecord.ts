import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporations";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { isAutopilotRun } from "@/lib/corporations/autopilot";
import { generateUniqueNPPNameAndGender } from "@/lib/npp/nameGenerator";
import {
  applyCeoSample,
  computeCeoSamples,
  isCeoRecordTurn,
  CEO_RECORD_CADENCE_TURNS,
} from "@/lib/nppAutonomy/v6/rules/ceoTrackRecord";
import type { CorporationLookups } from "./types";

/** Legacy enabled autopilot receives staff automatically without taking the CEO seat. */
export async function recordAutopilotAssistants(
  db: Db,
  lookups: Pick<CorporationLookups, "corporations" | "sectorsByCorp">,
  turn: number
): Promise<void> {
  const eligible = lookups.corporations.filter(isAutopilotRun);
  const missing = eligible.filter((corp) => !corp.autopilotAssistant);
  if (missing.length) {
    const ops: AnyBulkWriteOperation<Corporation>[] = missing.map((corp) => ({
      updateOne: {
        filter: {
          _id: corp._id,
          ceoVacant: { $ne: true },
          ceoType: { $ne: "npp" },
          suspended: { $ne: true },
          $and: [
            {
              $or: [
                { countryOwnerId: { $exists: false } },
                { countryOwnerId: { $type: "null" as const } },
              ],
            },
            {
              $or: [
                { caretakerCeo: { $exists: false } },
                { caretakerCeo: { $type: "null" as const } },
              ],
            },
          ],
          isNationalized: { $ne: true },
          "autopilot.enabledTurn": corp.autopilot!.enabledTurn,
          "autopilot.sessionId": corp.autopilot!.sessionId ?? { $exists: false },
          autopilotAssistant: { $exists: false },
          ceoId: corp.ceoId,
        },
        update: {
          $set: {
            autopilotAssistant: {
              id: new ObjectId().toHexString(),
              name: generateUniqueNPPNameAndGender([], 100, corp.countryId)?.name ?? "Alex Morgan",
              hiredTurn: turn,
              trackRecord: {},
            },
          },
        },
      },
    }));
    await corporationsCollection(db).bulkWrite(ops);
  }
  if (!isCeoRecordTurn(turn)) return;
  const staffed = eligible.filter(
    (corp) =>
      corp.autopilotAssistant &&
      turn >=
        Math.max(corp.autopilotAssistant.hiredTurn, corp.autopilot!.enabledTurn) +
          CEO_RECORD_CADENCE_TURNS
  );
  if (!staffed.length) return;
  const synthetic = staffed.map((corp) => ({
    _id: corp._id,
    ceoType: "npp",
    ceoId: corp.autopilotAssistant!.id,
    suspended: corp.suspended,
  }));
  const samples = computeCeoSamples(synthetic, lookups.sectorsByCorp);
  const marginByLane = new Map(
    samples.map((sample) => [`${sample.nppId}:${sample.lane}`, sample.relMarginPp])
  );
  const ops: AnyBulkWriteOperation<Corporation>[] = [];
  for (const corp of staffed) {
    const assistant = corp.autopilotAssistant!;
    if ((assistant.lastSampleTurn ?? -1) >= turn) continue;
    const lanes = new Set(
      (lookups.sectorsByCorp.get(corp._id.toString()) ?? [])
        .map((s) => s.sectorType)
        .filter((lane): lane is OperatingSectorType =>
          Object.hasOwn(OPERATING_SECTOR_TYPE_LABELS, lane)
        )
    );
    if (!lanes.size) continue;
    const record = { ...assistant.trackRecord };
    for (const lane of lanes)
      record[lane] = applyCeoSample(
        record[lane],
        marginByLane.get(`${assistant.id}:${lane}`) ?? 0,
        turn
      );
    ops.push({
      updateOne: {
        filter: {
          _id: corp._id,
          "autopilotAssistant.id": assistant.id,
          ceoVacant: { $ne: true },
          ceoType: { $ne: "npp" },
          suspended: { $ne: true },
          $and: [
            {
              $or: [
                { countryOwnerId: { $exists: false } },
                { countryOwnerId: { $type: "null" as const } },
              ],
            },
            {
              $or: [
                { caretakerCeo: { $exists: false } },
                { caretakerCeo: { $type: "null" as const } },
              ],
            },
          ],
          isNationalized: { $ne: true },
          "autopilot.enabledTurn": corp.autopilot!.enabledTurn,
          "autopilot.sessionId": corp.autopilot!.sessionId ?? { $exists: false },
          ceoId: corp.ceoId,
          $or: [
            { "autopilotAssistant.lastSampleTurn": { $exists: false } },
            { "autopilotAssistant.lastSampleTurn": { $lt: turn } },
          ],
        },
        update: {
          $set: {
            "autopilotAssistant.trackRecord": record,
            "autopilotAssistant.lastSampleTurn": turn,
          },
        },
      },
    });
  }
  if (ops.length) await corporationsCollection(db).bulkWrite(ops);
}
