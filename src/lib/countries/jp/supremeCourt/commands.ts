import type { Db, ObjectId, UpdateFilter } from "mongodb";
import { badRequest, conflict, notFound } from "@/lib/api/errors";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { japanSupremeCourtCollection } from "@/lib/db/repositories/japanSupremeCourt";
import { ministerialOrdersCollection } from "@/lib/db/repositories/ministerialOrders";
import { withSessionDb } from "@/lib/db/sessionDb";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import { resolveMinisterialOrderExpiresTurn } from "@/lib/cabinet/ministerialOrderLifecycle";
import {
  JAPAN_JUSTICE_SEATS,
  JAPAN_REVIEW_VOTING_TURNS,
  japanCourtCaseId,
  type JapanCaseTargetKind,
  type JapanJudicialVote,
} from "./rules";
import type { JapanCourtBench, JapanCourtCase } from "./types";

export const JAPAN_COURT_COUNTRY = COUNTRY_CONFIGS.JP.id;

export const japanReviewableLaws = {
  countryId: JAPAN_COURT_COUNTRY,
  scope: "national",
  repealedAt: { $exists: false },
  rate: { $exists: false },
  isGrant: { $ne: true },
} as const;

export const japanReviewableOrders = { countryId: JAPAN_COURT_COUNTRY, active: true } as const;

type JapanCourtActor = { _id: ObjectId; name: string; countryId: string };

export function japanCourtBench(db: Db) {
  return japanSupremeCourtCollection<JapanCourtBench>(db).findOne({ _id: "bench", kind: "bench" });
}

function courtCases(db: Db) {
  return japanSupremeCourtCollection<JapanCourtCase>(db);
}

async function openCourtTurn(db: Db, actor: JapanCourtActor): Promise<number> {
  if (actor.countryId !== JAPAN_COURT_COUNTRY)
    throw badRequest("Only Japanese characters can act in this court.");
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1, isProcessing: 1 } }
  );
  if (!state || state.isProcessing) throw conflict("Try again between turns.");
  return state.currentTurn;
}

export async function fileJapanCourtCase(
  db: Db,
  actor: JapanCourtActor,
  input: {
    kind: JapanCaseTargetKind;
    targetId: ObjectId;
    grounds: string;
  }
) {
  return withSessionDb(db, async (db) => {
    const turn = await openCourtTurn(db, actor);
    let title: string;
    let closesTurn = turn + JAPAN_REVIEW_VOTING_TURNS;
    if (input.kind === "law") {
      const law = await enactedLawsCollection(db).findOne({
        ...japanReviewableLaws,
        _id: input.targetId,
      });
      if (!law)
        throw notFound("That law is outside the court’s review or has already ceased to apply.");
      title = law.title;
    } else {
      const order = await ministerialOrdersCollection(db).findOne({
        ...japanReviewableOrders,
        _id: input.targetId,
      });
      if (!order) throw notFound("There is no active Japanese order with that ID.");
      closesTurn = Math.min(closesTurn, resolveMinisterialOrderExpiresTurn(order) - 1);
      if (closesTurn - turn < 2)
        throw conflict("That order will expire before the bench can review it.");
      title = order.orderName;
    }
    const id = japanCourtCaseId(input.kind, input.targetId.toHexString());
    const existing = await courtCases(db).findOne(
      { _id: id },
      { projection: { status: 1, result: 1 } }
    );
    if (existing) {
      if (existing.status === "decided" && existing.result?.judgment === "no-quorum") {
        await courtCases(db).updateOne(
          { _id: id, status: "decided", "result.judgment": "no-quorum" },
          {
            $set: {
              kind: "case",
              targetKind: input.kind,
              targetId: input.targetId,
              title,
              grounds: input.grounds,
              filedBy: actor._id,
              petitionerName: actor.name,
              filedTurn: turn,
              closesTurn,
              status: "open",
            },
            $unset: { result: "", decidedTurn: "", votes: "" },
          }
        );
        return { id, closesTurn };
      }
      throw conflict("The court has already received a case on this decision.");
    }
    const filed = await courtCases(db).updateOne(
      { _id: id },
      {
        $setOnInsert: {
          _id: id,
          kind: "case",
          targetKind: input.kind,
          targetId: input.targetId,
          title,
          grounds: input.grounds,
          filedBy: actor._id,
          petitionerName: actor.name,
          filedTurn: turn,
          closesTurn,
          status: "open",
        },
      },
      { upsert: true }
    );
    if (!filed.upsertedCount)
      throw conflict("The court has already received a case on this decision.");
    return { id, closesTurn };
  });
}

export async function appointJapanJustice(
  db: Db,
  actor: JapanCourtActor,
  seat: number,
  appointeeId: ObjectId
) {
  return withSessionDb(db, async (db) => {
    const turn = await openCourtTurn(db, actor);
    if (!Number.isInteger(seat) || seat < 1 || seat > JAPAN_JUSTICE_SEATS)
      throw badRequest("Choose a Grand Bench seat.");
    if (!(await isSittingLeader(db, JAPAN_COURT_COUNTRY, actor._id))) {
      throw badRequest("The Prime Minister makes appointments on behalf of the Cabinet.");
    }
    const appointee = await charactersCollection(db).findOne({
      _id: appointeeId,
      countryId: JAPAN_COURT_COUNTRY,
      currentOffice: null,
    });
    if (!appointee)
      throw badRequest("Choose a Japanese character who holds no other public office.");
    const bench = await japanCourtBench(db);
    const member = bench?.members[String(seat)];
    if (
      member &&
      (await charactersCollection(db).findOne(
        { _id: member.characterId, countryId: JAPAN_COURT_COUNTRY, currentOffice: null },
        { projection: { _id: 1 } }
      ))
    ) {
      throw conflict("That seat already has a serving justice.");
    }
    if (Object.values(bench?.members ?? {}).some((row) => row.characterId.equals(appointeeId))) {
      throw conflict("This character already holds a seat on the court.");
    }
    await japanSupremeCourtCollection<JapanCourtBench>(db).updateOne(
      { _id: "bench" },
      {
        $setOnInsert: { _id: "bench", kind: "bench" },
        $set: {
          [`members.${seat}`]: {
            characterId: appointeeId,
            name: appointee.name,
            appointedTurn: turn,
          },
        },
      },
      { upsert: true }
    );
    return { seat, name: appointee.name };
  });
}

export async function voteJapanCourtCase(
  db: Db,
  actor: JapanCourtActor,
  caseId: string,
  vote: JapanJudicialVote
) {
  return withSessionDb(db, async (db) => {
    const turn = await openCourtTurn(db, actor);
    const bench = await japanCourtBench(db);
    const seat = Object.entries(bench?.members ?? {}).find(([, member]) =>
      member.characterId.equals(actor._id)
    )?.[0];
    if (
      !seat ||
      !(await charactersCollection(db).findOne(
        { _id: actor._id, countryId: JAPAN_COURT_COUNTRY, currentOffice: null },
        { projection: { _id: 1 } }
      ))
    ) {
      throw badRequest("Only serving justices can vote.");
    }
    const update: UpdateFilter<JapanCourtCase> = {
      $set: { [`votes.${seat}`]: { characterId: actor._id, vote } },
    };
    const saved = await courtCases(db).updateOne(
      {
        _id: caseId,
        kind: "case",
        status: "open",
        closesTurn: { $gt: turn },
        filedBy: { $ne: actor._id },
      },
      update
    );
    if (!saved.matchedCount) throw conflict("This case is closed or you are its petitioner.");
    return { caseId, vote };
  });
}
