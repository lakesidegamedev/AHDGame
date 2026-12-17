import type { ObjectId } from "mongodb";
import type { japanCourtVerdict, JapanCaseTargetKind, JapanJudicialVote } from "./rules";

export type JapanCourtBench = {
  _id: "bench";
  kind: "bench";
  members: Record<string, { characterId: ObjectId; name: string; appointedTurn: number }>;
};

export type JapanCourtCase = {
  _id: string;
  kind: "case";
  targetKind: JapanCaseTargetKind;
  targetId: ObjectId;
  title: string;
  grounds: string;
  filedBy: ObjectId;
  petitionerName: string;
  filedTurn: number;
  closesTurn: number;
  status: "open" | "decided";
  votes?: Record<string, { characterId: ObjectId; vote: JapanJudicialVote }>;
  result?: ReturnType<typeof japanCourtVerdict> | { judgment: "moot" };
  decidedTurn?: number;
};
