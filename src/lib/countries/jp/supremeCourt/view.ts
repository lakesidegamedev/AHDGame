import type { Db, ObjectId } from "mongodb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { japanSupremeCourtCollection } from "@/lib/db/repositories/japanSupremeCourt";
import { ministerialOrdersCollection } from "@/lib/db/repositories/ministerialOrders";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import {
  japanCourtBench,
  JAPAN_COURT_COUNTRY,
  japanReviewableLaws,
  japanReviewableOrders,
} from "./commands";
import { JAPAN_JUSTICE_SEATS, japanCourtCaseId, JAPAN_GRAND_BENCH_QUORUM } from "./rules";
import type { JapanCourtCase } from "./types";

export async function getJapanCourtView(db: Db, viewer?: { _id: ObjectId; countryId: string }) {
  const resident = viewer?.countryId === JAPAN_COURT_COUNTRY ? viewer._id : undefined;
  const court = japanSupremeCourtCollection<JapanCourtCase>(db);
  const [bench, open, history, laws, orders, state, canAppoint, docketed] = await Promise.all([
    japanCourtBench(db),
    court.find({ kind: "case", status: "open" }).sort({ closesTurn: 1 }).toArray(),
    court.find({ kind: "case", status: "decided" }).sort({ decidedTurn: -1 }).limit(24).toArray(),
    resident
      ? enactedLawsCollection(db)
          .find(japanReviewableLaws, { projection: { title: 1 } })
          .sort({ enactedAt: -1 })
          .toArray()
      : [],
    resident
      ? ministerialOrdersCollection(db)
          .find(japanReviewableOrders, { projection: { orderName: 1 } })
          .sort({ issuedTurn: -1 })
          .toArray()
      : [],
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    resident ? isSittingLeader(db, JAPAN_COURT_COUNTRY, resident) : false,
    resident ? court.distinct("_id", { kind: "case" }) : [],
  ]);
  const members = Object.values(bench?.members ?? {});
  const eligible = members.length
    ? await charactersCollection(db)
        .find(
          {
            _id: { $in: members.map((member) => member.characterId) },
            countryId: JAPAN_COURT_COUNTRY,
            currentOffice: null,
          },
          { projection: { _id: 1 } }
        )
        .toArray()
    : [];
  const serving = new Set(eligible.map((character) => character._id.toHexString()));
  const seats = Array.from({ length: JAPAN_JUSTICE_SEATS }, (_, index) => {
    const seat = index + 1;
    const member = bench?.members[String(seat)];
    const active = member && serving.has(member.characterId.toHexString()) ? member : undefined;
    return {
      seat,
      name: active?.name ?? null,
      isMySeat: Boolean(active && resident?.equals(active.characterId)),
    };
  });
  const mySeat = seats.find(({ isMySeat }) => isMySeat)?.seat;
  const reviewed = new Set(docketed);
  const appointees = canAppoint
    ? await charactersCollection(db)
        .find(
          {
            countryId: JAPAN_COURT_COUNTRY,
            currentOffice: null,
            _id: { $nin: members.map((member) => member.characterId) },
          },
          { projection: { name: 1 } }
        )
        .sort({ name: 1 })
        .toArray()
    : [];
  return {
    seats,
    mySeat,
    canAppoint,
    canFile: Boolean(resident),
    quorum: JAPAN_GRAND_BENCH_QUORUM,
    currentTurn: state?.currentTurn ?? 0,
    appointees: appointees.map(({ _id, name }) => ({ id: _id.toHexString(), name })),
    cases: [...open, ...history].map(
      ({
        _id,
        targetKind,
        title,
        grounds,
        petitionerName,
        filedBy,
        closesTurn,
        status,
        result,
        votes,
      }) => ({
        id: _id,
        targetKind,
        title,
        grounds,
        petitionerName,
        closesTurn,
        status,
        result,
        canVote: Boolean(
          mySeat &&
          resident &&
          !resident.equals(filedBy) &&
          status === "open" &&
          (state?.currentTurn ?? 0) < closesTurn
        ),
        myVote: mySeat ? (votes?.[String(mySeat)]?.vote ?? null) : null,
      })
    ),
    targets: [
      ...laws
        .filter((row) => !reviewed.has(japanCourtCaseId("law", row._id.toHexString())))
        .map((row) => ({ id: row._id.toHexString(), kind: "law" as const, label: row.title })),
      ...orders
        .filter((row) => !reviewed.has(japanCourtCaseId("order", row._id.toHexString())))
        .map((row) => ({
          id: row._id.toHexString(),
          kind: "order" as const,
          label: row.orderName,
        })),
    ],
  };
}

export type JapanCourtView = Awaited<ReturnType<typeof getJapanCourtView>>;
