import type { CountryId } from "@/lib/constants/countries";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import type { ActiveModifier } from "./activeModifier";
import { ensureGovernmentApproval } from "./ensureGovernmentApproval";
import type { Db, ObjectId } from "mongodb";

export type NationalCrisisApprovalEffect = {
  delta: number;
  startsAtTurn: number;
  expiresAtTurn: number;
} & ({ holderId?: never; holderTurn?: never } | { holderId: string; holderTurn: number });

export type NationalCrisisApproval = Record<string, NationalCrisisApprovalEffect[]>;

/** One pressure value per crisis and source per turn, so retries replace it. */
export async function writeCrisisApprovalPressure(
  db: Db,
  countryIds: readonly string[],
  crisisId: ObjectId,
  source: "authored" | "intent",
  turn: number,
  delta: number
): Promise<void> {
  if (countryIds.length === 0 || delta === 0) return;
  await ensureGovernmentApproval(db, countryIds);
  await governmentApprovalsCollection(db).updateMany(
    { _id: { $in: countryIds as CountryId[] } },
    {
      $set: {
        [`nationalCrisisApproval.${source}_${crisisId.toHexString()}`]: [
          { delta, startsAtTurn: turn, expiresAtTurn: turn + 1 },
        ],
      },
    }
  );
}

const NATIONAL_QUESTION_SOURCE = "national_question";

/** Standing effect of a country's national question, renewed every turn. */
export async function writeNationalQuestionApproval(
  db: Db,
  countryId: CountryId,
  turn: number,
  delta: number
): Promise<void> {
  const field = `nationalCrisisApproval.${NATIONAL_QUESTION_SOURCE}`;
  await governmentApprovalsCollection(db).updateOne(
    { _id: countryId },
    delta === 0
      ? { $unset: { [field]: "" } }
      : { $set: { [field]: [{ delta, startsAtTurn: turn, expiresAtTurn: turn + 2 }] } }
  );
}

function pressureLabel(source: string): string {
  if (source === NATIONAL_QUESTION_SOURCE) return "National question and traits";
  return source.startsWith("settlement_") ? "Crisis response record" : "Ongoing crisis pressure";
}

export function nationalCrisisApprovalSnapshot(
  effects: NationalCrisisApproval | undefined,
  turn: number,
  leader: { key: string | null; sinceTurn: number | null }
): { modifiers: ActiveModifier[]; expired: Record<string, ""> } {
  const modifiers: ActiveModifier[] = [];
  const expired: Record<string, ""> = {};
  const holder = leader.key?.replace(/^npp:/, "");
  for (const [source, entries] of Object.entries(effects ?? {})) {
    if (entries.every((entry) => entry.expiresAtTurn <= turn)) {
      expired[`nationalCrisisApproval.${source}`] = "";
      continue;
    }
    const effect = entries
      .filter(
        (entry) =>
          entry.startsAtTurn <= turn &&
          turn < entry.expiresAtTurn &&
          (entry.holderId === undefined ||
            (entry.holderId === holder && entry.holderTurn >= (leader.sinceTurn ?? 0)))
      )
      .reduce((sum, entry) => sum + entry.delta, 0);
    if (effect === 0) continue;
    modifiers.push({
      id: `crisis_approval_${source}`,
      label: pressureLabel(source),
      effect,
      marginEffect: 0,
      source: "metric",
    });
  }
  return { modifiers, expired };
}
